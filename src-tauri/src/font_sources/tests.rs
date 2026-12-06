use super::{
    cache::Source,
    registry::{FaceIdentity, OutlinePin},
    *,
};
use crate::fontgen::{rasterize, stage_bitmap, BitmapOptions, OutlineFormat, RasterRequest};
use bytes::Bytes;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    ops::ControlFlow,
    path::Path,
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tokio::sync::mpsc;

const ID: PresetId = PresetId::SimplifiedChinese;
const TEST_OUTLINE: &[u8] = include_bytes!("../../tests/fixtures/fontgen/fixture.ttf");
const FIXTURE: OutlinePin = OutlinePin {
    version: "1.0",
    url: "",
    filename: "fixture.ttf",
    bytes: TEST_OUTLINE.len(),
    sha256: "356a56de11589d75167fdac059cad4d1e22db20c098ec85b709b2fa609b1fd6f",
    face: FaceIdentity {
        index: 0,
        family: "Celeste Lab",
        style: "Regular",
        version_name: "Version 1.0",
        format: OutlineFormat::TrueType,
    },
    license: "MIT",
    license_url: "",
    license_notice: include_str!("../../../LICENSE"),
    copyright: "Original geometric fixture created for Celeste Dialogue Editor tests",
};
const WRONG_FACE: OutlinePin = OutlinePin {
    face: FaceIdentity {
        family: "Wrong family",
        ..FIXTURE.face
    },
    ..FIXTURE
};

fn fixture(
    length: Option<u64>,
) -> (
    Source,
    mpsc::Sender<Result<Bytes, String>>,
    Arc<AtomicUsize>,
) {
    let (sender, chunks) = mpsc::channel(4);
    let opened = Arc::new(AtomicUsize::new(0));
    (
        Source::Fixture {
            length,
            chunks,
            opened: Arc::clone(&opened),
        },
        sender,
        opened,
    )
}

fn full_fixture() -> Source {
    let (source, sender, _) = fixture(Some(TEST_OUTLINE.len() as u64));
    sender
        .try_send(Ok(Bytes::from_static(TEST_OUTLINE)))
        .unwrap();
    source
}

fn outline_path(root: &Path) -> PathBuf {
    root.join(format!("{}.outline", FIXTURE.sha256))
}

async fn until(cache: &Cache, predicate: impl Fn(&DownloadStatus) -> bool) -> DownloadStatus {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(status) = cache.status(ID) {
                if predicate(&status) {
                    return status;
                }
                assert!(
                    !matches!(
                        status,
                        DownloadStatus::Cancelled
                            | DownloadStatus::Ready
                            | DownloadStatus::Failed { .. }
                    ),
                    "unexpected terminal status: {status:?}"
                );
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .expect("font download state expected within five seconds")
}

fn target() -> BitmapTarget<'static> {
    let target = &ID.profile().unwrap().target;
    BitmapTarget {
        virtual_path: target.virtual_path,
        face: target.face,
        logical_size: target.logical_size,
        baseline: target.baseline,
        line_height: target.line_height,
    }
}

#[test]
fn registry_exposes_only_the_accepted_bucket_and_public_metadata() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    let sources = FontSources::new(root.clone());
    let presets = sources.presets().unwrap();
    assert_eq!(presets.len(), 5);
    let accepted = [
        (PresetId::Japanese, "2.004", "Dialog/Fonts/japanese.fnt"),
        (PresetId::Korean, "2.004", "Dialog/Fonts/korean.fnt"),
        (
            PresetId::SimplifiedChinese,
            "1.004",
            "Dialog/Fonts/chinese.fnt",
        ),
        (PresetId::Russian, "2.000", "Dialog/Fonts/russian.fnt"),
    ];
    assert_eq!(
        presets
            .iter()
            .filter(|preset| preset.status == PresetStatus::DownloadRequired)
            .count(),
        accepted.len()
    );
    for (id, version, path) in accepted {
        let preset = presets.iter().find(|preset| preset.id == id).unwrap();
        assert_eq!(preset.status, PresetStatus::DownloadRequired);
        assert_eq!(preset.version, Some(version));
        assert_eq!(preset.license, Some("OFL-1.1"));
        let profile = id.profile().unwrap();
        assert_eq!(profile.target.virtual_path, path);
        assert_eq!(preset_for_target(&profile.target), Some(id));
        assert!(sources.cached_preset(&profile.target).unwrap().is_none());
    }
    assert_eq!(
        presets
            .iter()
            .find(|preset| preset.id == PresetId::Other)
            .unwrap()
            .status,
        PresetStatus::LicensingUnavailable
    );
    assert!(PresetId::Other.profile().is_none());
    assert!(sources.start_download(PresetId::Other).is_err());
    assert!(!root.exists());
    assert_eq!(preset_for_target(&target()), Some(ID));
    assert_eq!(
        preset_for_target(&BitmapTarget {
            virtual_path: "Dialog/custom.fnt",
            ..target()
        }),
        None
    );
    assert_eq!(
        preset_for_target(&BitmapTarget {
            baseline: 52,
            ..target()
        }),
        None
    );
    assert_eq!(
        preset_for_target(&BitmapTarget {
            logical_size: 65.0,
            ..target()
        }),
        None
    );
    assert!(sources.cached_preset(&target()).unwrap().is_none());
    let ipc = serde_json::to_string(&presets).unwrap();
    assert!(!ipc.contains("raster") && !ipc.contains("raw.githubusercontent.com"));
}

#[tokio::test]
async fn explicit_download_reports_progress_and_is_reused_across_instances() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    let cache = Arc::new(Cache::new(root.clone()));
    assert!(matches!(
        cache.lookup(&FIXTURE).unwrap(),
        CacheEntry::Missing
    ));
    assert!(!root.exists());
    let (source, sender, opened) = fixture(Some(FIXTURE.bytes as u64));
    assert_eq!(
        cache.start(ID, &FIXTURE, source).unwrap(),
        DownloadStatus::Checking
    );
    sender
        .send(Ok(Bytes::from_static(&TEST_OUTLINE[..100])))
        .await
        .unwrap();
    until(&cache, |status| matches!(status, DownloadStatus::Downloading { received: 100, total } if *total == FIXTURE.bytes)).await;
    assert!(!outline_path(&root).exists());
    let (second, _sender, opened_second) = fixture(None);
    assert!(matches!(
        cache.start(ID, &FIXTURE, second).unwrap(),
        DownloadStatus::Downloading { .. }
    ));
    sender
        .send(Ok(Bytes::from_static(&TEST_OUTLINE[100..])))
        .await
        .unwrap();
    drop(sender);
    until(&cache, |status| *status == DownloadStatus::Ready).await;
    assert_eq!(opened.load(Ordering::Relaxed), 1);
    assert_eq!(opened_second.load(Ordering::Relaxed), 0);
    let notice = fs::read_to_string(root.join(format!("{}.license.txt", FIXTURE.sha256))).unwrap();
    assert!(notice.contains(FIXTURE.copyright) && notice.contains(FIXTURE.license_notice));

    drop(cache);
    let restarted = Arc::new(Cache::new(root));
    assert!(
        matches!(restarted.lookup(&FIXTURE).unwrap(), CacheEntry::Ready(bytes) if bytes == TEST_OUTLINE)
    );
    let (offline, _sender, opened) = fixture(None);
    restarted.start(ID, &FIXTURE, offline).unwrap();
    until(&restarted, |status| *status == DownloadStatus::Ready).await;
    assert_eq!(opened.load(Ordering::Relaxed), 0);
}

#[tokio::test]
async fn cancellation_drops_a_stalled_transfer_and_allows_retry() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    let cache = Arc::new(Cache::new(root.clone()));
    let (source, sender, _) = fixture(None);
    cache.start(ID, &FIXTURE, source).unwrap();
    sender
        .send(Ok(Bytes::from_static(&TEST_OUTLINE[..10])))
        .await
        .unwrap();
    until(&cache, |status| {
        matches!(status, DownloadStatus::Downloading { received: 10, .. })
    })
    .await;
    assert_eq!(cache.cancel(ID), Some(DownloadStatus::Cancelling));
    until(&cache, |status| *status == DownloadStatus::Cancelled).await;
    assert!(sender.is_closed());
    assert!(!root.exists());
    cache.start(ID, &FIXTURE, full_fixture()).unwrap();
    until(&cache, |status| *status == DownloadStatus::Ready).await;
    assert_eq!(fs::read(outline_path(&root)).unwrap(), TEST_OUTLINE);
    assert_eq!(cache.cancel(ID), Some(DownloadStatus::Ready));
}

#[tokio::test]
async fn failures_preserve_corrupt_cache_until_a_verified_retry_can_replace_it() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    fs::create_dir(&root).unwrap();
    let cache = Arc::new(Cache::new(root.clone()));
    let invalid = vec![1; FIXTURE.bytes];
    fs::write(outline_path(&root), &invalid).unwrap();
    assert!(matches!(
        cache.lookup(&FIXTURE).unwrap(),
        CacheEntry::Invalid
    ));
    for (pin, length, chunks, message) in [
        (&FIXTURE, Some(1), vec![], "different outline size"),
        (
            &FIXTURE,
            None,
            vec![Ok(Bytes::from(vec![0; FIXTURE.bytes + 1]))],
            "exceeds the expected size",
        ),
        (
            &FIXTURE,
            None,
            vec![Ok(Bytes::from_static(b"truncated"))],
            "SHA-256",
        ),
        (
            &FIXTURE,
            None,
            vec![
                Ok(Bytes::from_static(b"partial")),
                Err("fixture disconnected".into()),
            ],
            "fixture disconnected",
        ),
        (
            &FIXTURE,
            None,
            vec![Ok(Bytes::copy_from_slice(&invalid))],
            "SHA-256",
        ),
        (
            &WRONG_FACE,
            None,
            vec![Ok(Bytes::from_static(TEST_OUTLINE))],
            "face identity",
        ),
    ] {
        let (source, sender, _) = fixture(length);
        for chunk in chunks {
            sender.try_send(chunk).unwrap();
        }
        drop(sender);
        cache.start(ID, pin, source).unwrap();
        let status = until(&cache, |status| {
            matches!(status, DownloadStatus::Failed { .. })
        })
        .await;
        assert!(
            matches!(status, DownloadStatus::Failed { message: actual } if actual.contains(message))
        );
        assert_eq!(fs::read(outline_path(&root)).unwrap(), invalid);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    }
    cache.start(ID, &FIXTURE, full_fixture()).unwrap();
    until(&cache, |status| *status == DownloadStatus::Ready).await;
    assert!(
        matches!(cache.lookup(&FIXTURE).unwrap(), CacheEntry::Ready(bytes) if bytes == TEST_OUTLINE)
    );
}

#[tokio::test]
async fn concurrent_application_instances_publish_only_verified_files() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    let first = Arc::new(Cache::new(root.clone()));
    let second = Arc::new(Cache::new(root.clone()));
    first.start(ID, &FIXTURE, full_fixture()).unwrap();
    second.start(ID, &FIXTURE, full_fixture()).unwrap();
    tokio::join!(
        until(&first, |status| *status == DownloadStatus::Ready),
        until(&second, |status| *status == DownloadStatus::Ready)
    );
    assert_eq!(fs::read(outline_path(&root)).unwrap(), TEST_OUTLINE);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn retry_replaces_a_redirected_entry_without_touching_its_target() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    fs::create_dir(&root).unwrap();
    let original = directory.path().join("personal-font.ttf");
    fs::write(&original, TEST_OUTLINE).unwrap();
    std::os::unix::fs::symlink(&original, outline_path(&root)).unwrap();
    let cache = Arc::new(Cache::new(root.clone()));
    assert!(matches!(
        cache.lookup(&FIXTURE).unwrap(),
        CacheEntry::Invalid
    ));
    let interrupted = root.join(".outline-download-orphan.part");
    let partial = fs::File::create(&interrupted).unwrap();
    partial
        .set_times(
            fs::FileTimes::new()
                .set_modified(std::time::SystemTime::now() - Duration::from_secs(90_000)),
        )
        .unwrap();
    drop(partial);

    cache.start(ID, &FIXTURE, full_fixture()).unwrap();
    until(&cache, |status| *status == DownloadStatus::Ready).await;
    assert!(fs::symlink_metadata(outline_path(&root)).unwrap().is_file());
    assert_eq!(fs::read(original).unwrap(), TEST_OUTLINE);
    assert!(!interrupted.exists());
}

#[test]
fn local_selection_keeps_bytes_in_memory_and_uses_opaque_handles() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    let sources = FontSources::new(root.clone());
    let first = sources
        .select_local("fixture.ttf".into(), TEST_OUTLINE)
        .unwrap();
    assert_eq!(first.faces[0].family, "Celeste Lab");
    assert_eq!(&*sources.local_outline(&first.id).unwrap(), TEST_OUTLINE);
    assert!(sources
        .select_local("invalid.ttf".into(), b"broken".as_slice())
        .is_err());
    assert!(sources.local_outline(&first.id).is_some());
    let collection = include_bytes!("../../tests/fixtures/fontgen/fixture.otc");
    let replacement = sources
        .select_local("fixture.otc".into(), collection.as_slice())
        .unwrap();
    assert_eq!(replacement.faces.len(), 2);
    assert!(sources.local_outline(&first.id).is_none());
    assert_eq!(
        &*sources.local_outline(&replacement.id).unwrap(),
        collection
    );
    assert!(!root.exists());
}

#[tokio::test]
#[ignore = "downloads the pinned outline only with explicit opt-in"]
async fn pinned_chinese_outline() {
    if std::env::var("CELESTE_TEST_REAL").as_deref() != Ok("1")
        || std::env::var("CELESTE_TEST_PINNED_CHINESE").as_deref() != Ok("1")
    {
        eprintln!("SKIP pinned Chinese outline: set CELESTE_TEST_REAL=1 and CELESTE_TEST_PINNED_CHINESE=1");
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("font-outlines");
    let sources = FontSources::new(root.clone());
    sources.start_download(ID).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(100), async {
        loop {
            match sources.download_status(ID).unwrap() {
                DownloadStatus::Ready => return Ok(()),
                DownloadStatus::Failed { message } => return Err(message),
                _ => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    })
    .await
    .expect("production outline download timed out");
    result.expect("pinned outline should download and verify");
    drop(sources);
    let sources = FontSources::new(root);
    let (profile, outline) = sources.cached_preset(&target()).unwrap().unwrap();
    // 4A calibration and held-out sets from historical-manifest.json, with the 4A
    // probe's signed metrics and decoded alpha masks hashed in scalar order.
    let points: Vec<_> = concat!(
        "一中水山心的明上下了你看那座们想回遇谢警，。（：、A0.",
        "二十人日月火口门我好吗吧会来慢间爬赢藏攀梦醒走不？）“”！2B,!?"
    )
    .chars()
    .collect();
    let batch = rasterize(
        &outline,
        RasterRequest {
            face_index: profile.outline.face.index,
            settings: profile.raster,
            scalars: &points,
            covered: &BTreeSet::new(),
            kerning_pairs: &[('A', '?')],
        },
        |_| ControlFlow::Continue(()),
    )
    .unwrap();
    assert_eq!((batch.baseline, batch.line_height), (52, 65));
    assert_eq!(batch.glyphs().len(), 62);
    assert!(batch.unsupported().is_empty());
    assert!(batch.kerning().is_empty());
    let mut hash = Sha256::new();
    for (&point, glyph) in batch.glyphs() {
        for value in [
            point as i32,
            glyph.width as i32,
            glyph.height as i32,
            glyph.left,
            glyph.top,
            glyph.advance,
            glyph.linear_advance_16_16,
            glyph.grid_advance_26_6,
        ] {
            hash.update(value.to_le_bytes());
        }
        hash.update(&glyph.alpha);
    }
    assert_eq!(
        format!("{:x}", hash.finalize()),
        "08cacddfc6759b8c77bea3a7b9b4fb66c9f409e383caa75e10458490b686e80f"
    );
    let staged = stage_bitmap(target(), &batch, BitmapOptions::default(), |_| {
        ControlFlow::Continue(())
    })
    .unwrap();
    assert_eq!(staged.virtual_path, "Dialog/Fonts/chinese.fnt");
    assert!(staged
        .descriptor
        .unwrap()
        .contains("lineHeight=\"64\" base=\"51\""));
    assert!(!staged.pages.is_empty());
}
