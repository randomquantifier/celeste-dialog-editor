"""Draw the fixed-profile review samples without fitting on the displayed text."""
import json,sys
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from confirm import PROBE,ROOT,reports,reference
from controlled import Settings,rasterize
from evaluate import lab

sets=json.loads((ROOT/'sets.json').read_text())
line='안녕하세요! 게임도 하고 별빛도 봐요.'
sets['korean']['mixed']=line
(ROOT/'sets.json').write_text(json.dumps(sets,ensure_ascii=False,indent=2)+'\n')
for case in ('korean-1.004','korean-2.004'):
    report=reports[case]
    bitmap=reference(report)
    path=ROOT/report['provenance']['outline']
    points={int(s[2:],16) for s in report['calibration']+report['heldout']}
    heldout={int(s[2:],16) for s in report['heldout']}
    assert len(set(map(ord,line))&heldout)>=5
    rasters={name:rasterize(PROBE,path.read_bytes(),0,points,Settings(**cfg))
             for name,cfg in report['settings'].items()}
    dest=ROOT/'results'/case
    lab.sheet(dest/'mixed-comparison.png',bitmap,rasters,line,heldout,case+' | Bitmap raster evaluation')
    report['provenance']['mixed_sample']=line
    (dest/'evaluation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')

# Mirror the editor's 64-size layout and 192-size effect texture selection.
base=reference(reports['renogare64-local'])
effect=reference(reports['renogare192-local'])
text=sets['renogare64']['mixed']
points=set(map(ord,text))
heldout=set(map(ord,sets['renogare64']['heldout']))
outline=(ROOT/reports['renogare64-local']['provenance']['outline']).read_bytes()
both=[rasterize(PROBE,outline,0,points,Settings(**reports[f'renogare{n}-local']['settings']['controlled'])) for n in (64,192)]
width=sum(base.glyphs[p].advance for p in map(ord,text))
canvas=Image.new('RGB',(int(228+2.5*width+80),340),'#151c26')
draw=ImageDraw.Draw(canvas)
body=ImageFont.load_default(17)
draw.text((22,18),'Renogare v1.000 | 64-size layout with the 192-size effect texture',font=ImageFont.load_default(25),fill='white')
draw.text((22,52),'Amber = generated held-out glyphs. Both columns preserve the 64-size layout.',font=body,fill='#bac7d9')
for index,(name,bitmap,scale,raster) in enumerate(zip(('Ordinary 1x · bitmap 64','Effect 1.5x · bitmap 192'),(base,effect),(1,1.5),both)):
    x=210+(width+28)*index
    draw.text((x,87),name,font=body,fill='#f6f1e7')
    draw_scale=scale*(64/int(bitmap.info['size']))
    for row,label in enumerate(('Vanilla','Existing + held-out')):
        y=110+row*110
        draw.text((22,y+26),label,font=body,fill='#f6f1e7')
        draw.rounded_rectangle((x-10,y,int(x+scale*width+20),y+92),8,fill='#222e3e')
        pen=x
        for i,point in enumerate(map(ord,text)):
            generated=bool(row and point in heldout and point in raster.glyphs)
            tile=raster.glyphs[point] if generated else bitmap.glyphs[point]
            if tile.mask.width and tile.mask.height:
                mask=tile.mask.resize((max(1,round(tile.mask.width*draw_scale)),max(1,round(tile.mask.height*draw_scale))),Image.Resampling.BILINEAR)
                canvas.paste('#ffcb80' if generated else '#f6f1e7',
                             (round(pen+tile.x*draw_scale),round(y+15+(tile.y+bitmap.base)*draw_scale)),mask)
            metric=both[0].glyphs.get(point,base.glyphs[point]) if generated else base.glyphs[point]
            pen+=metric.advance*scale
            if not generated and i+1<len(text):
                pen+=base.kern.get((point,ord(text[i+1])),0)*scale
canvas.save(ROOT/'renogare-effect-bucket.png')

images=[]
for case in ('japanese-2.004','korean-2.004','russian-2.000'):
    with Image.open(ROOT/'results'/case/'mixed-comparison.png') as image:
        heading=image.crop((0,0,image.width,125)); row=image.crop((0,549,image.width,714))
        panel=Image.new('RGB',(image.width,290),'#151c26')
        panel.paste(heading,(0,0));panel.paste(row,(0,125))
        panel.thumbnail((1500,260))
        images.append(panel)
sheet=Image.new('RGB',(max(im.width for im in images),sum(im.height for im in images)),'#151c26')
y=0
for im in images:
    sheet.paste(im,(0,y));y+=im.height
sheet.save(ROOT/'mixed-comparison-overview.png')
