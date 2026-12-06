"""Independent fixed-profile glyph confirmation and production-backend proof."""
import csv,hashlib,json,os,statistics,subprocess,sys,tempfile
from collections import defaultdict
from pathlib import Path
from fontTools.ttLib import TTFont
from compare import Bitmap, distance
from controlled import Settings,rasterize

ROOT=Path(__file__).parent
PROBE=Path(sys.argv[1])
reports={p.parent.name:json.loads(p.read_text()) for p in (ROOT/'results').glob('*/evaluation.json')}

def reference(report):
    folder=ROOT/report['provenance']['reference']
    return Bitmap(folder/(folder.name+'.fnt'),folder)

def shape(config, points):
    outline=ROOT/config['provenance']['outline']
    data=outline.read_bytes()
    result={}
    ordered=sorted(points)
    for idx in range(0,len(ordered),384):
        r=rasterize(PROBE,data,0,set(ordered[idx:idx+384]),Settings(**config['settings']['controlled']))
        result.update(r.glyphs)
    return result

def category(point):
    if 0x3040<=point<=0x309f: return 'hiragana'
    if 0x30a0<=point<=0x30ff: return 'katakana'
    if 0x4e00<=point<=0x9fff: return 'Han'
    if 0xac00<=point<=0xd7a3: return 'Hangul syllables'
    if 0x400<=point<=0x52f: return 'Cyrillic'
    return 'other'

def confirmation(group, keys):
    a,b=(reports[k] for k in keys)
    bitmap=reference(a)
    held={int(p[2:],16) for p in a['calibration']+a['heldout']+b['calibration']+b['heldout']}
    points={code for code,glyph in bitmap.glyphs.items() if glyph.mask.getbbox() and code not in held}
    ga,gb=shape(a,points),shape(b,points)
    spread=defaultdict(list)
    with (ROOT/f'{group}-confirmation.csv').open('w',newline='') as f:
        writer=csv.writer(f);writer.writerow(['scalar','group',*keys])
        for point in sorted(ga.keys()&gb.keys()):
            aa,bb=distance(bitmap.glyphs[point],ga[point]),distance(bitmap.glyphs[point],gb[point])
            c=category(point);spread[c].append((aa,bb));spread['all'].append((aa,bb))
            writer.writerow((f'U+{point:04X}',c,round(aa,6),round(bb,6)))
    return {grp:{'count':len(pairs),'mean_alpha_distance':dict(zip(keys,[round(statistics.mean(series),4) for series in zip(*pairs)])),
                 'wins':dict(zip(keys,[sum(a<b for a,b in pairs),sum(b<a for a,b in pairs)]))}
            for grp,pairs in spread.items()}

def audit_kerning(config):
    bitmap=reference(config)
    outline=ROOT/config['provenance']['outline']
    with TTFont(outline,lazy=True) as font:
        tables=[table for table in ('kern','GPOS') if table in font]
        cmap=set(font.getBestCmap() or {})
    available={pair:amount for pair,amount in bitmap.kern.items() if set(pair)<=cmap}
    points={code for pair in available for code in pair}
    r=rasterize(PROBE,outline.read_bytes(),0,points,Settings(**config['settings']['controlled'])) if points else None
    actual=r.kern if r else {}
    errors=[abs(amount-actual.get(pair,0)) for pair,amount in available.items()]
    return {'tables':tables,'nonzero_original_pairs':len(bitmap.kern),
            'pairs_with_outline_coverage':len(available),'nonzero_generated_on_original_pairs':sum(pair in actual for pair in available),
            'mean_absolute_error_px':round(statistics.mean(errors),3) if errors else None,
            'max_absolute_error_px':max(errors,default=None)}

def production(case,config):
    out=ROOT/'results'/case/'production'
    info=config['reference_bitmap']
    s=config['settings']['controlled']
    points=''.join(map(chr,sorted({int(s[2:],16) for s in config['calibration']+config['heldout']})))
    virtual='Dialog/Fonts/'+Path(config['provenance']['reference']).name+'.fnt'
    args=[ROOT/'verify-production',ROOT/config['provenance']['outline'],out,
          *[round(s[k]*64) for k in ('ppem_x','ppem_y','metric_x')],s['sample'],s['hint'],round(s['weight']*64),
          s['baseline_shift'],s['advance'],s['rounding'],s['kerning'],s['kerning_rounding'],virtual,
          info['face'],info['size'],info['base'],points,info['lineHeight']]
    if os.environ.get('VERIFY_REGISTRY') == '1':
        with tempfile.TemporaryDirectory(dir=ROOT) as cache:
            os.link(ROOT/config['provenance']['outline'], Path(cache)/(config['outline_sha256']+'.outline'))
            result=subprocess.check_output([str(x) for x in args]+[cache],text=True)
    else:
        result=subprocess.check_output([str(x) for x in args],text=True)
    digest=hashlib.sha256((out/'glyph-stream.bin').read_bytes()).hexdigest()
    assert digest==config['profile_digest'], (case,digest,config['profile_digest'])
    staged=Bitmap(out/virtual)
    assert (staged.base,staged.line_height)==(int(info['base']),int(info['lineHeight']))
    assert len(staged.glyphs)==len(points)
    (out/'verification.txt').write_text(result+f'Glyph stream SHA-256 {digest} matches the calibrated lab profile.\n')
    print(case,result.strip(),flush=True)
    return {'glyph_stream_match':True,'sha256':digest,'count':len(staged.glyphs),'face_info':result.splitlines()[0]}

if __name__=='__main__':
    selected=sys.argv[2:]
    if selected:
        for k in selected:
            value=production(k,reports[k])
            (ROOT/'results'/k/'production/verification.json').write_text(json.dumps(value,indent=2)+'\n')
    else:
        output={}
        for family,keys in {'japanese':['japanese-1.004','japanese-2.004'],'korean':['korean-1.004','korean-2.004'],
                            'russian':['russian-2.000','russian-current']}.items():
            output[family]=confirmation(family,keys)
        output['kerning']={k:audit_kerning(config) for k,config in reports.items()}
        (ROOT/'confirmation.json').write_text(json.dumps(output,indent=2)+'\n')
        print(json.dumps(output,indent=2))
