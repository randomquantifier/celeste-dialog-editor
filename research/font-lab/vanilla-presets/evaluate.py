"""Run the 4A evaluator with font-specific sizing seeds and production-supported settings."""
import concurrent.futures
import itertools
import json
import os
import statistics
import struct
import sys
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from fontTools.ttLib import TTFont
import importlib.util
lab_path = Path(os.environ["CELESTE_FONT_LAB"]) / "evaluate-ft.py"
spec = importlib.util.spec_from_file_location("evaluate_ft", lab_path)
lab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lab)
from controlled import Settings, quantize, rasterize

ROOT = Path(__file__).parent
PROBE = Path(sys.argv[1])
CASES = {
    'japanese-1.004': ('japanese','cjk-1.004/NotoSansCJKjp-Medium.otf'),
    'japanese-2.004': ('japanese','cjk-2.004/NotoSansCJKjp-Medium.otf'),
    'korean-1.004': ('korean','cjk-1.004/NotoSansCJKkr-Medium.otf'),
    'korean-2.004': ('korean','cjk-2.004/NotoSansCJKkr-Medium.otf'),
    'russian-2.000': ('russian','russian-historical/NotoSans-Medium.ttf'),
    'russian-current': ('russian','russian-current/NotoSans-Medium.ttf'),
    'renogare64-local': ('renogare64','renogare-local/Renogare.otf'),
    'renogare192-local': ('renogare192','renogare-local/Renogare.otf'),
}

def cutoff(metrics):
    return (metrics['alpha_distance'] <= .29
            and 0.88 <= metrics['alpha_mass_ratio'] <= 1.12
            and max(metrics['width_mae_px'], metrics['height_mae_px']) <= 1.5
            and max(metrics['xoffset_mae_px'], metrics['baseline_y_mae_px']) <= 1
            and metrics['advance_mae_px'] <= .5)

def compare(reference, raster, text):
    stats = lab.summarize(reference, raster.glyphs, text)
    pairs = [(reference.glyphs[ord(c)], raster.glyphs[ord(c)]) for c in text]
    masses = [sum(sum(g.mask.tobytes()) for g in gs) for gs in zip(*pairs)]
    stats['alpha_mass_ratio'] = round(masses[1] / masses[0],4)
    stats['signed_advance_bias_px'] = round(statistics.mean(b.advance-a.advance for a,b in pairs),4)
    stats['signed_vertical_bias_px'] = round(statistics.mean(b.y-a.y for a,b in pairs),4)
    stats['worst_alpha_distance'] = round(max(lab.distance(a,b) for a,b in pairs),4)
    return stats

def score(reference, raster, train):
    result = compare(reference, raster, train)
    return lab.shape_cost(result) + abs(result['alpha_mass_ratio']-1) * 2

def calibrate(exe, data, face, reference, train, holdout, logical):
    from io import BytesIO
    with TTFont(BytesIO(data), fontNumber=face, lazy=True) as font:
        os2 = font['OS/2']
        seed = round(logical * font['head'].unitsPerEm / (os2.usWinAscent + os2.usWinDescent))
    points = set(map(ord, train))
    spans = range(seed-6, seed+7, 2)
    trials = []
    for x,y,(sample,hint) in itertools.product(spans, spans, [(1,'native'),(4,'none'),(4,'native'),(4,'light')]):
        settings = Settings(x,y,sample=sample,hint=hint,kerning='none')
        raster = rasterize(exe,data,face,points,settings)
        trials.append((score(reference,raster,train),settings))
    _, provisional = min(trials, key=lambda trial:trial[0])
    refined=[]
    for x,y,w in itertools.product((-1,0,1),(-1,0,1),(-.5,0,.5)):
        settings=replace(provisional,ppem_x=provisional.ppem_x+x,ppem_y=provisional.ppem_y+y,weight=w)
        refined.append((score(reference,rasterize(exe,data,face,points,settings),train),settings))
    shifted=[]
    for _,setting in sorted(refined,key=lambda trial:trial[0])[:6]:
        for shift in (-2,-1,0,1,2):
            cfg=replace(setting,baseline_shift=shift)
            shifted.append((score(reference,rasterize(exe,data,face,points,cfg),train),cfg))
    _, shape=min(shifted,key=lambda trial:trial[0])
    metrics=[]
    for x in range(round(seed*.8), round(seed*1.24)+1):
        cfg=replace(shape,metric_x=x)
        ras=rasterize(exe,data,face,points,cfg)
        for kind,rounding in itertools.product(('linear','grid'),('nearest','floor','ceil')):
            errors=[abs(reference.glyphs[p].advance-quantize(getattr(ras.glyphs[p],kind),rounding)) for p in points]
            metrics.append((statistics.mean(errors),abs(x-shape.ppem_x),kind!='linear',
                            replace(cfg,advance=kind,rounding=rounding)))
    best=min(metrics,key=lambda trial:trial[:3])[3]
    ref_pairs={p for p in reference.kern if set(p)<=points}
    pair_trials=[]
    if ref_pairs:
        for mode,rounding in itertools.product(('unfitted','grid','none'),('nearest','truncate','floor','ceil')):
            cfg=replace(best,kerning=mode,kerning_rounding=rounding)
            r=rasterize(exe,data,face,points,cfg)
            errors=sum(abs(reference.kern.get(p,0)-r.kern.get(p,0)) for p in ref_pairs|r.kern.keys())
            pair_trials.append((errors,cfg))
        best=min(pair_trials,key=lambda trial:trial[0])[1]
    configs={'nominal':Settings(logical,logical,sample=1,hint='auto',kerning='none'),
             'shape_only':shape,'controlled':best}
    all_points=set(map(ord,train+holdout))
    return configs,{k:rasterize(exe,data,face,all_points,cfg) for k,cfg in configs.items()}

def write_bitmap(out, virtual, data, face, logical, run, config, **kwargs):
    if logical > 128:
        kwargs['texture']=512
    return lab_write(out, virtual, data, face, logical, run, config, **kwargs)

lab_write=lab.write_bitmap
lab.write_bitmap=write_bitmap
lab.calibrate=calibrate
lab.score=compare

def run(case):
    group, relative=CASES[case]
    manifest=json.loads((ROOT/'sets.json').read_text())[group]
    outline=ROOT/relative
    reference_dir=ROOT/'reference'/group
    fnt=reference_dir/(group+'.fnt')
    out=ROOT/'results'/case
    # The vanilla game is never opened by the evaluator.
    report=lab.evaluate(PROBE,outline,0,fnt,reference_dir,manifest['fit'],manifest['heldout'],out,
                        {'label':case,'mixed_sample':manifest['mixed'],'outline':relative,'reference':'reference/'+group})
    bitmap=lab.Bitmap(fnt,reference_dir)
    settings=Settings(**report['settings']['controlled'])
    scalars={int(p[2:],16) for p in report['calibration']+report['heldout']}
    ras=rasterize(PROBE,outline.read_bytes(),0,scalars,settings)
    digest=sha256()
    for point, glyph in sorted(ras.glyphs.items()):
        digest.update(struct.pack('<8i',point,*glyph.mask.size,glyph.x,glyph.y,glyph.advance,
                                  round(glyph.linear*65536),round(glyph.grid*64)))
        digest.update(glyph.mask.tobytes())
    with TTFont(outline,lazy=True) as source:
        cmap=set(source.getBestCmap() or {})
        report['outline'].update({k:source['name'].getDebugName(i) for k,i in
                    [('legacy_style',2),('postscript',6),('license_url',14),('typographic_family',16),('typographic_style',17),('copyright',0)]})
        report['outline'].update(weight=source['OS/2'].usWeightClass,cmap_count=len(cmap),
                                 size_bytes=outline.stat().st_size,format='CFF' if 'CFF ' in source else 'TrueType')
        report['vanilla_coverage']={'matched':len(cmap&bitmap.glyphs.keys()), 'total':len(bitmap.glyphs),
                                  'missing':[f'U+{c:04X}' for c in sorted(bitmap.glyphs.keys()-cmap)]}
    report['profile_digest']=digest.hexdigest()
    report['accepted_metrics']=cutoff(report['quality']['controlled']['heldout'])
    sets={label:{int(s[2:],16) for s in report[label]} for label in ('calibration','heldout')}
    report['kerning_groups']={}
    for label,points in sets.items():
        pairs={p for p in bitmap.kern if set(p)<=points}|{p for p in ras.kern if set(p)<=points}
        errors=[abs(bitmap.kern.get(p,0)-ras.kern.get(p,0)) for p in pairs]
        report['kerning_groups'][label]={'pairs':len(pairs),'mean_abs_error_px':statistics.mean(errors) if errors else None,
                                        'max_abs_error_px':max(errors,default=None)}
    (out/'evaluation.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n')
    print(case,report['settings']['controlled'],report['quality']['controlled']['heldout'],report['kerning_groups']['heldout'],flush=True)

if __name__=='__main__':
    selected=sys.argv[2:] or list(CASES)
    (ROOT/'results').mkdir(exist_ok=True)
    with concurrent.futures.ProcessPoolExecutor(max_workers=min(5,len(selected))) as pool:
        list(pool.map(run, selected))
