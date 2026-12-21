"""Add a fourth launch descriptor to the unchanged rotating stream benchmark."""
from pathlib import Path
p=Path('tools/bench-browser.mjs')
s=p.read_text()
untouched=s[s.index('async function measureStream'):s.index('function report(')]
def change(before,after):
    global s
    assert s.count(before)==1, before
    s=s.replace(before,after)
change("kind === 'goose' || kind === 'baseline'", "kind === 'goose' || kind === 'baseline' || kind === 'serializer'")
for field in ['HOST','ENGINE','ASSETS']:
    var='env.BASE_'+field
    change(' : '+var+';', " : kind === 'serializer' ? env.SERIAL_"+field+' : '+var+';')
change("['baseline', 'goose', 'chromium']", "['baseline', 'serializer', 'goose', 'chromium']")
assert untouched in s
Path('tools/four-stream.mjs').write_text(s)
