"""Build site/index.html from src/page.html with the engine and app scripts inlined."""
import pathlib, re
root = pathlib.Path(__file__).parent
page = (root / 'src/page.html').read_text()
engine = (root / 'src/engine.js').read_text()
app = (root / 'src/app.js').read_text()
assert page.count('/*__ENGINE__*/') == 1 and page.count('/*__APP__*/') == 1
out = page.replace('/*__ENGINE__*/', engine).replace('/*__APP__*/', app)
for bad in ['—', '–']:
    assert bad not in out, 'dash found: %r' % bad
assert '</script' not in engine.replace('</script>', '') and '</script' not in app
(root / 'site').mkdir(exist_ok=True)
(root / 'site/index.html').write_text(out)
print('site/index.html', len(out.encode()), 'bytes')
