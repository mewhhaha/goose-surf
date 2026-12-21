"""Export #167's original inputs in addition to running the full pinned suite unchanged."""
from pathlib import Path
p=Path("test/retained.mjs").read_text()
def cut(a,b):
    i=p.index(a)
    return p[i:p.index(b,i)]
body=cut('function checkPanels(', "if (process.env.PROFILE_COMPOSITED_REPAINT")
key='  assert.deepEqual(live.images,reference.images,name);'
assert body.count(key)==1
body=body.replace(key,key+'\n  cases.push({name,metrics,html,sequence});')
Path('test/emit-91.mjs').write_text(
    "import {writeFileSync} from 'node:fs';\nconst cases=[];\n"+
    cut("import { execFileSync", "const changes =")+
    cut("function captureFrames(", "  return {images, modes, rasters};")+
    "  return {images, modes, rasters};\n}\n"+body+
    "\nawait checkBackdropDependencies();\nwriteFileSync('out/paint-91/inputs.json',JSON.stringify(cases));\n")
