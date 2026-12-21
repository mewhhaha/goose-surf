"""One throwaway instrumented build after the unmodified paired measurements."""
from pathlib import Path
def replace(path, old, new):
    p=Path(path)
    s=p.read_text()
    assert s.count(old)==1,(path,old)
    p.write_text(s.replace(old,new))

p='src/ks_paint.goose'
replace('src/es_core.goose','profile_canvas_paint: bool = false,','paint_probe: i64[8] = [0; 8], profile_canvas_paint: bool = false,')
replace(p,'if repaint_profile { es.profile_canvas_parts = [0; 6]; }',
        'if repaint_profile { es.paint_probe = [0; 8]; es.profile_canvas_parts = [0; 6]; }')
anchor='                for part in 6 {'
replace(p,anchor,'''                for pin in 8 {
                    if pin > 0 { out(es, ","); }
                    out_int(es, es.paint_probe[pin]);
                }
                out(es, "],\\"canvasOriginal\\":[");
'''+anchor)
anchor='        // Long chains of intersecting backdrops can be cheaper to redraw'
replace(p,anchor,'''        for n in es.frame_damage.len {
            let rect = es.frame_damage[n];
            es.paint_probe[4] += (rect.end - rect.x) * (rect.bottom - rect.y);
        }
'''+anchor)
anchor='                    frame_invalidate(es, fl.tight);'
replace(p,anchor,'                    es.paint_probe[5] += 1;\n'+anchor)
anchor='                    let cell = iv * w + iu;'
replace(p,anchor,anchor+'''
                    let label = es.raster_tags[blend_tags + cell];
                    if label == 0 { es.paint_probe[0] += 1; }
                    else if label >= 2 && label < 128 { es.paint_probe[1] += 1; }
                    else { es.paint_probe[2] += 1; }''')
anchor='es.raster_tags[blend_tags + cell], alpha, fu, fv);\n                } else {'
replace(p,anchor,anchor+'\n                    if mode == 11 || mode == 12 { es.paint_probe[3] += 1; }')
anchor='        let blend_tags = if use_stored'
replace(p,anchor,'        let blend_time = page_ticks(es);\n'+anchor)
anchor='    }\n    if patch >= 0 {\n        let stride = (ox1 - ox0) * 3;'
replace(p,anchor,'        if mode == 11 || mode == 12 { es.paint_probe[6] += page_ticks(es) - blend_time; }\n'+anchor)
anchor='            else if d.k == 4 { paint_effects(es, d.box, f.item + 1, d.f); }'
replace(p,anchor,'''            else if d.k == 4 {
                let t0 = page_ticks(es);
                paint_effects(es, d.box, f.item + 1, d.f);
                if f.bd_spread { es.paint_probe[7] += page_ticks(es) - t0; }
            }''')
replace('tools/profile-blends.mjs','rows.push({frame:rows.length','rows.push({probe:raster.canvasParts,frame:rows.length')
