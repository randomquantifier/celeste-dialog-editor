use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};
use yaml_rust2::parser::{Event, Parser};

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, PartialEq, Eq)]
struct Requirement {
    name: String,
    version: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Module {
    identity: Requirement,
    required: Vec<Requirement>,
    optional: Vec<Requirement>,
}

impl Module {
    pub fn name(&self) -> &str {
        &self.identity.name
    }
}

// Everest uses the YAML failsafe schema: plain scalars are strings, including versions
// with leading zeros or suffixes. Consume parser events before any scalar coercion.
enum Node {
    String(String),
    List(Vec<Node>),
    Map(HashMap<String, Node>),
}

pub fn parse_modules(bytes: &[u8]) -> Result<Vec<Module>> {
    let text = std::str::from_utf8(bytes).map_err(|err| err.to_string())?;
    let mut parser = Parser::new_from_str(text.strip_prefix('\u{feff}').unwrap_or(text));
    if event(&mut parser)? != Event::StreamStart {
        return Err("Invalid YAML stream.".into());
    }
    let root = match event(&mut parser)? {
        Event::StreamEnd => return Ok(Vec::new()),
        Event::DocumentStart => node(&mut parser, 0)?,
        _ => return Err("Invalid YAML document.".into()),
    };
    if event(&mut parser)? != Event::DocumentEnd || event(&mut parser)? != Event::StreamEnd {
        return Err("Everest metadata must contain one YAML document.".into());
    }
    let roots = match &root {
        Node::List(items) => items.as_slice(),
        _ => std::slice::from_ref(&root),
    };
    Ok(roots
        .iter()
        .filter_map(|value| {
            let Node::Map(fields) = value else {
                return None;
            };
            Some(Module {
                identity: requirement(value)?,
                required: requirements(fields.get("Dependencies")),
                optional: requirements(fields.get("OptionalDependencies")),
            })
        })
        .collect())
}

fn event(parser: &mut Parser<impl Iterator<Item = char>>) -> Result<Event> {
    parser
        .next_token()
        .map(|(event, _)| event)
        .map_err(|error| error.to_string())
}

fn node(parser: &mut Parser<impl Iterator<Item = char>>, depth: usize) -> Result<Node> {
    let next = event(parser)?;
    value(parser, next, depth)
}

fn value(
    parser: &mut Parser<impl Iterator<Item = char>>,
    next: Event,
    depth: usize,
) -> Result<Node> {
    if depth > 64 {
        return Err("Everest metadata exceeds the YAML nesting limit.".into());
    }
    match next {
        Event::Scalar(text, _, _, _) => Ok(Node::String(text)),
        Event::Alias(_) => Err("YAML aliases are disabled in Everest metadata.".into()),
        Event::SequenceStart(..) => {
            let mut items = Vec::new();
            loop {
                let next = event(parser)?;
                if next == Event::SequenceEnd {
                    return Ok(Node::List(items));
                }
                items.push(value(parser, next, depth + 1)?);
            }
        }
        Event::MappingStart(..) => {
            let mut fields = HashMap::new();
            loop {
                let next = event(parser)?;
                if next == Event::MappingEnd {
                    return Ok(Node::Map(fields));
                }
                let key = value(parser, next, depth + 1)?;
                let item = node(parser, depth + 1)?;
                if let Node::String(key) = key {
                    if fields.insert(key.clone(), item).is_some() {
                        return Err(format!("Duplicate YAML key {key}."));
                    }
                }
            }
        }
        _ => Err("Invalid YAML value.".into()),
    }
}

fn requirement(value: &Node) -> Option<Requirement> {
    let Node::Map(fields) = value else {
        return None;
    };
    let Some(Node::String(name)) = fields.get("Name") else {
        return None;
    };
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let version = match fields.get("Version") {
        Some(Node::String(text)) => Some(text.clone()),
        Some(Node::Map(_)) => Some("[object Object]".into()),
        Some(Node::List(items)) => {
            Some(items.iter().map(yaml_string).collect::<Vec<_>>().join(","))
        }
        None => None,
    };
    Some(Requirement {
        name: name.into(),
        version,
    })
}

fn yaml_string(node: &Node) -> String {
    match node {
        Node::String(s) => s.clone(),
        Node::Map(_) => "[object Object]".into(),
        Node::List(items) => items.iter().map(yaml_string).collect::<Vec<_>>().join(","),
    }
}

fn requirements(node: Option<&Node>) -> Vec<Requirement> {
    match node {
        Some(Node::List(items)) => items.iter().filter_map(requirement).collect(),
        _ => Vec::new(),
    }
}

pub fn path_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

pub fn name_order(a: &str, b: &str) -> Ordering {
    thread_local! {
        static COLLATOR: icu_collator::CollatorBorrowed<'static> =
            icu_collator::Collator::try_new(icu_locale::locale!("en").into(), Default::default())
                .expect("bundled English collation data");
    }
    COLLATOR.with(|collator| collator.compare(a, b))
}

pub struct Metadata {
    pub path: PathBuf,
    pub modules: Vec<Module>,
    pub issue: Option<String>,
}

impl Metadata {
    pub fn label(&self) -> String {
        self.modules
            .first()
            .map(|module| module.name().to_owned())
            .unwrap_or_else(|| path_name(&self.path))
    }
}

fn version_parts(text: Option<&str>) -> Option<[f64; 4]> {
    let prefix = text?.split(['-', '+']).next()?;
    let mut result = [-1.0; 4];
    for (i, part) in prefix.split('.').enumerate() {
        if i >= 4 || part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        result[i] = part.parse().ok()?;
    }
    Some(result)
}

fn compare_versions(a: Option<&str>, b: Option<&str>) -> Ordering {
    let a = version_parts(a).unwrap_or([-1.0; 4]);
    let b = version_parts(b).unwrap_or([-1.0; 4]);
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

fn compatible(wanted: Option<&str>, installed: Option<&str>) -> bool {
    if wanted.is_none_or(str::is_empty) {
        return true;
    }
    let current = version_parts(installed);
    if current.is_some_and(|v| v[..2] == [0.0, 0.0]) {
        return true;
    }
    match (version_parts(wanted), current) {
        (Some(a), Some(b)) => a[0] == b[0] && b >= a,
        _ => wanted == installed,
    }
}

type Candidate<'a> = (usize, &'a Module);

struct Resolution<'a> {
    packs: &'a [Metadata],
    index: HashMap<&'a str, Vec<Candidate<'a>>>,
    selected: HashMap<&'a str, Candidate<'a>>,
    stack: Vec<usize>,
    mounted: HashSet<usize>,
    layers: Vec<usize>,
    diagnostics: Vec<String>,
    seen: HashSet<String>,
}

enum Step<'a> {
    Visit(usize),
    Register(usize, &'a Module),
    Requirement(usize, &'a Module, &'a Requirement, bool),
    Finish(usize),
}

impl<'a> Resolution<'a> {
    fn warn(&mut self, message: String) {
        if self.seen.insert(message.clone()) {
            self.diagnostics.push(message);
        }
    }

    fn visit(&mut self, source: usize) {
        let mut work = vec![Step::Visit(source)];
        while let Some(step) = work.pop() {
            match step {
                Step::Visit(source) => self.enter(source, &mut work),
                Step::Register(source, module) => {
                    self.selected
                        .entry(module.name())
                        .or_insert((source, module));
                }
                Step::Requirement(source, module, requirement, optional) => {
                    if let Some(next) =
                        self.choose_requirement(source, module, requirement, optional)
                    {
                        work.push(Step::Visit(next));
                    }
                }
                Step::Finish(source) => {
                    self.stack.pop();
                    self.mounted.insert(source);
                    self.layers.push(source);
                }
            }
        }
    }

    fn enter(&mut self, source: usize, work: &mut Vec<Step<'a>>) {
        if let Some(position) = self.stack.iter().position(|&id| id == source) {
            let cycle = self.stack[position..]
                .iter()
                .copied()
                .chain([source])
                .map(|id| self.packs[id].label())
                .collect::<Vec<_>>()
                .join(" → ");
            self.warn(format!("Dependency cycle · {cycle}"));
            return;
        }
        if self.mounted.contains(&source) {
            return;
        }
        self.stack.push(source);
        work.push(Step::Finish(source));
        for module in self.packs[source].modules.iter().rev() {
            for (requirements, optional) in [(&module.optional, true), (&module.required, false)] {
                for requirement in requirements.iter().rev() {
                    work.push(Step::Requirement(source, module, requirement, optional));
                }
            }
            work.push(Step::Register(source, module));
        }
    }

    fn choose_requirement(
        &mut self,
        source: usize,
        module: &Module,
        requirement: &Requirement,
        optional: bool,
    ) -> Option<usize> {
        let name = requirement.name.as_str();
        if matches!(name, "Celeste" | "Everest" | "EverestCore")
            || self.packs[source]
                .modules
                .iter()
                .any(|module| module.name() == name)
        {
            return None;
        }
        let wanted = requirement.version.as_deref();
        let candidates = self.index.get(name).map(Vec::as_slice).unwrap_or_default();
        let owner = format!(
            "{}{}",
            module.name(),
            if optional { " optional" } else { "" }
        );
        if candidates.is_empty() {
            if !optional {
                let suffix = wanted
                    .filter(|s| !s.is_empty())
                    .map(|s| format!(" {s}"))
                    .unwrap_or_default();
                self.warn(format!("{owner} · Missing dependency {name}{suffix}"));
            }
            return None;
        }
        let previous = self.selected.get(name).copied();
        let best = previous.or_else(|| {
            candidates
                .iter()
                .copied()
                .filter(|(_, m)| compatible(wanted, m.identity.version.as_deref()))
                // Stable ties match the oracle's stable sort of candidate input order.
                .reduce(|a, b| {
                    let order = compare_versions(
                        b.1.identity.version.as_deref(),
                        a.1.identity.version.as_deref(),
                    )
                    .then_with(|| {
                        name_order(
                            &self.packs[a.0].path.to_string_lossy(),
                            &self.packs[b.0].path.to_string_lossy(),
                        )
                        .reverse()
                    });
                    if order.is_gt() {
                        b
                    } else {
                        a
                    }
                })
        });
        if let Some((pack, selected)) =
            best.filter(|(_, m)| compatible(wanted, m.identity.version.as_deref()))
        {
            if candidates.len() > 1 {
                self.warn(format!(
                    "Duplicate module {name} · using {} {}",
                    path_name(&self.packs[pack].path),
                    selected.identity.version.as_deref().unwrap_or("")
                ));
            }
            Some(pack)
        } else {
            let found = previous
                .map(|(_, m)| {
                    m.identity
                        .version
                        .as_deref()
                        .unwrap_or("unknown version")
                        .into()
                })
                .unwrap_or_else(|| {
                    candidates
                        .iter()
                        .map(|(_, m)| m.identity.version.as_deref().unwrap_or("unknown version"))
                        .collect::<Vec<_>>()
                        .join(", ")
                });
            self.warn(format!(
                "{owner} · {name} requires {}, found {found}",
                wanted.unwrap_or("undefined")
            ));
            None
        }
    }
}

pub fn resolve(packs: &[Metadata], extras: &[usize]) -> (Vec<usize>, Vec<String>) {
    let mut state = Resolution {
        packs,
        index: HashMap::new(),
        selected: HashMap::new(),
        stack: Vec::new(),
        mounted: HashSet::new(),
        layers: Vec::new(),
        diagnostics: Vec::new(),
        seen: HashSet::new(),
    };
    for (id, pack) in packs.iter().enumerate() {
        for module in &pack.modules {
            state
                .index
                .entry(module.name())
                .or_default()
                .push((id, module));
        }
    }
    state.visit(0);
    for &extra in extras {
        state.visit(extra);
    }
    state.layers.retain(|id| *id != 0 && !extras.contains(id));
    state.layers.extend_from_slice(extras);
    state.layers.push(0);
    (state.layers, state.diagnostics)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dependency_order_and_diagnostics_match_electron() {
        let packs = [
            ("active", "- Name: Active\n  Dependencies: [{Name: Pack, Version: 1.2}, {Name: Missing}, {Name: Wrong, Version: 2.0}]\n  OptionalDependencies: [{Name: Optional}, {Name: Absent}]"),
            ("low.zip", "- Name: Pack\n  Version: 1.1"),
            ("custom.zip", "- Name: Pack\n  Version: 1.5\n  Dependencies: [{Name: Grandchild}]"),
            ("grand.zip", "- Name: Grandchild\n  Dependencies: [{Name: Pack}]"),
            ("optional", "- Name: Optional"),
            ("wrong", "- Name: Wrong\n  Version: 3.0"),
            ("manual.zip", ""),
        ].map(|(path, yaml)| Metadata { path: path.into(), modules: parse_modules(yaml.as_bytes()).unwrap(), issue: None });
        let (layers, diagnostics) = resolve(&packs, &[6]);
        assert_eq!(layers, [3, 2, 4, 6, 0]);
        assert_eq!(
            diagnostics,
            [
                "Duplicate module Pack · using custom.zip 1.5",
                "Dependency cycle · Pack → Grandchild → Pack",
                "Active · Missing dependency Missing",
                "Active · Wrong requires 2.0, found 3.0",
            ]
        );
    }

    #[test]
    fn keeps_failsafe_scalars_and_disables_aliases() {
        let modules = parse_modules(
            b"Name: 012\nVersion: 01.00\nDependencies: [{Name: Foo, Version: 1.2.0-beta}]",
        )
        .unwrap();
        assert_eq!(modules[0].name(), "012");
        assert_eq!(modules[0].identity.version.as_deref(), Some("01.00"));
        assert_eq!(
            modules[0].required[0].version.as_deref(),
            Some("1.2.0-beta")
        );
        assert!(parse_modules(b"- &module {Name: A}\n- *module").is_err());
        assert!(parse_modules(b"Name: A\n---\nName: B").is_err());
        assert!(!compatible(Some("1.2.0"), Some("1.2")));
        assert!(compatible(Some("1.2"), Some("0.0.0")));
        assert!(compatible(Some("0.32.4"), Some("0.33.4")));
        assert!(!compatible(Some("0.33.5"), Some("0.33.4")));
        assert!(compatible(Some("not-semver"), Some("not-semver")));
    }
    #[test]
    fn long_dependency_chains_do_not_recurse_on_the_native_stack() {
        let packs = (0..4096)
            .map(|index| {
                let name = format!("Pack{index}");
                let required = (index < 4095)
                    .then(|| Requirement {
                        name: format!("Pack{}", index + 1),
                        version: None,
                    })
                    .into_iter()
                    .collect();
                Metadata {
                    path: PathBuf::from(&name),
                    issue: None,
                    modules: vec![Module {
                        identity: Requirement {
                            name,
                            version: None,
                        },
                        required,
                        optional: Vec::new(),
                    }],
                }
            })
            .collect::<Vec<_>>();
        let (layers, warnings) = resolve(&packs, &[]);
        assert_eq!(layers, (0..4096).rev().collect::<Vec<_>>());
        assert!(warnings.is_empty());
    }
}
