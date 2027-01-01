"""Show captured manual and visual WPT cards to a person, who decides them.

    python3 -B -S tools/review-manual-wpt.py docs/manual-wpt-batch-1

opens nothing by itself: it prints a local address to open. The page shows each
pending card with its pictures and its checks. What the person records becomes
one review.json next to each attempt with those pictures. Nothing is recorded
without an answer to every check, and no review is ever replaced.

    python3 -B -S tools/review-manual-wpt.py docs/manual-wpt-batch-1 --sheet FILE.md

writes the same cards, without any answers, as a page for reading.
"""
import argparse
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets

import manual_wpt
from manual_wpt import audit, digest, require, text, unique

SOURCE = 'https://github.com/web-platform-tests/wpt/blob/'


def describe(steps):
    """What was done to the page before a picture."""
    said = []
    for step in steps:
        if 'hover' in step:
            said.append('pointer over ' + step['hover'])
        if 'press' in step:
            said.append('mouse button down on ' + step['press'])
        if 'release' in step:
            said.append('mouse button up')
        if 'wheel' in step:
            said.append('mouse wheel {} px right, {} px down'.format(*step['wheel']))
        if 'key' in step:
            said.append(step['key'] + ' key')
    return ', '.join(said) or 'nothing done yet'


def groups(receipts):
    """The cards to decide. Hosts with the same pictures of a test share one."""
    result = {}
    for folder in sorted(path.parent for path in receipts.glob('*/attempt.json')):
        raw = (folder / 'attempt.json').read_bytes()
        attempt = json.loads(raw, object_pairs_hook=unique)
        card = attempt['card']
        report = audit(card, folder, expected_build=attempt.get('producer'))
        name = folder.name.removeprefix(card['host'] + '-')
        shown = [(frame, attempt['captures'][frame]['sha256']) for frame in card['frames']] if report['execution'] == 'executed' else [folder.name]
        group = result.setdefault(json.dumps([name, shown]), dict(name=name, card=card, folders=[], reports=[]))
        group['folders'].append(folder)
        group['reports'].append(report)
    known = [name for batch in [manual_wpt.CASES, *manual_wpt.BATCHES.values()] for name in batch]
    return sorted(result.values(), key=lambda g: (known.index(g['name']) if g['name'] in known else len(known), g['folders'][0].name))


def record(group, answers):
    """Writes the decision of a person for each attempt of a card."""
    card, reviewer, verdict = group['card'], answers.get('reviewer'), answers.get('verdict')
    given = answers.get('observations')
    require(text(reviewer), 'name the reviewer')
    require(isinstance(given, dict) and set(given) == set(card['checks']), 'answer every check')
    observations = {}
    for check in card['checks']:
        met, note = given[check].get('met'), given[check].get('note', '')
        require(type(met) is bool and isinstance(note, str), 'answer every check')
        require(met or text(note), 'say what is different: ' + check)
        observations[check] = dict(met=met, note=note.strip() or 'The reviewer confirmed this check in the pictures.')
    pending = {f: r['card'] for f, r in zip(group['folders'], group['reports']) if r['state'] == 'manual-required'}
    require(pending, 'nothing is pending for this card')
    written = []
    try:
        for folder, own in pending.items():
            raw = (folder / 'attempt.json').read_bytes()
            review = dict(kind='human', reviewer=reviewer.strip(), attemptSha256=digest(raw), observations=observations, verdict=verdict)
            with (folder / 'review.json').open('x') as out:
                written.append(folder / 'review.json')
                out.write(json.dumps(review, indent=2, ensure_ascii=False) + '\n')
            audit(own, folder, expected_build=json.loads(raw)['producer'])
    except Exception:
        for path in written:
            path.unlink()
        raise
    return pending


def hosts(group):
    return ' and '.join('Node' if f.name.startswith('node-') else 'native' for f in group['folders'])


def sheet(receipts, target):
    """The cards as Markdown, with no answers."""
    folder = os.path.relpath(receipts, target.parent)
    lines = [f'# Cards of `{receipts.name}`', '', 'Made by `tools/review-manual-wpt.py`. Decisions are not shown here: each is a',
             '`review.json` next to its attempt. [How to review](manual-wpt.md#review-a-batch).', '']
    for number, group in enumerate(groups(receipts), 1):
        card = group['card']
        lines += [f'## {number}. {group["name"]}', '', f'[{card["url"]}]({SOURCE}{card["wpt"]}{card["url"]}) · {card["kind"]} · {hosts(group)}', '',
                  '> ' + card['criterion'].replace('<', '&lt;'), '']
        if group['reports'][0]['execution'] != 'executed':
            lines += ['Blocked: ' + group['reports'][0]['reason'], '']
            continue
        names, steps = card['frames'], card.get('steps', {})
        lines += ['| ' + ' | '.join(f'{n.capitalize()}: {describe(steps[n])}' if steps else n.capitalize() for n in names) + ' |', '|' + ' --- |' * len(names),
                  '| ' + ' | '.join(f'![{group["name"]} {n}]({folder}/{group["folders"][0].name}/{n}.png)' for n in names) + ' |', '']
        lines += [f'- {check}' for check in card['checks']] + ['']
    target.write_text('\n'.join(lines).rstrip() + '\n')


STYLE = '''body { font: 16px/1.5 system-ui; max-width: 1640px; margin: auto; padding: 16px 16px 50vh }
header { position: sticky; top: 0; z-index: 1; background: Canvas; padding: 8px 0; border-bottom: 1px solid GrayText }
section { border-bottom: 1px solid GrayText; padding: 16px 0 } .pictures { display: flex; flex-wrap: wrap; gap: 16px } figure { margin: 8px 0; flex: 0 1 802px } figcaption, small { color: GrayText }
img { max-width: 100%; border: 1px solid GrayText } blockquote { font-size: 1.2em; margin: 8px 0 } fieldset { border: 0; padding: 4px 0; margin: 0 }
textarea { width: 100%; box-sizing: border-box } .done { opacity: .6 } output { font-weight: bold; margin-left: 8px } :root { color-scheme: light dark }'''
SCRIPT = '''const reviewer = document.querySelector('#reviewer');
for (const form of document.forms) {
  const rows = [...form.querySelectorAll('fieldset')], [pass, fail] = form.querySelectorAll('button'), said = form.querySelector('output');
  const answers = () => rows.map(row => row.querySelector('input:checked')?.value);
  const update = () => {
    const given = answers(), all = given.every(Boolean) && reviewer.value.trim();
    rows.forEach((row, i) => { row.querySelector('textarea').hidden = given[i] !== 'no'; });
    pass.disabled = !all || given.includes('no');
    fail.disabled = !all || !given.includes('no');
  };
  form.addEventListener('input', update);
  reviewer.addEventListener('input', update);
  update();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const given = answers(), observations = {};
    rows.forEach((row, i) => { observations[row.dataset.check] = { met: given[i] === 'yes', note: given[i] === 'no' ? row.querySelector('textarea').value : '' }; });
    const answer = await fetch('record', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ card: form.id, reviewer: reviewer.value, verdict: event.submitter.value, observations }) });
    said.textContent = await answer.text();
    if (answer.ok) { form.closest('section').classList.add('done'); for (const e of form.elements) e.disabled = true; form.closest('section').nextElementSibling?.scrollIntoView(); }
  });
}'''


def page(receipts):
    cards = groups(receipts)
    shown = []
    for number, group in enumerate(cards):
        card, states = group['card'], {r['state'] for r in group['reports']}
        head = (f'<h2>{number + 1} of {len(cards)} · {escape(group["name"])}</h2><small><a href="{escape(SOURCE + card["wpt"] + card["url"])}" target="_blank" rel="noreferrer">'
                f'{escape(card["url"])}</a> · {card["kind"]} · {hosts(group)}{" (same pictures)" if len(group["folders"]) > 1 else ""}</small>'
                f'<blockquote>{escape(card["criterion"])}</blockquote>')
        if 'manual-required' not in states:
            first = group['reports'][0]
            head += f'<p>{escape(first["state"])}: {escape(first["verdict"] or first.get("reason") or "")} {escape(first.get("reviewer", ""))}</p>'
            shown.append(f'<section class="done">{head}</section>')
            continue
        steps = card.get('steps', {})
        pictures = ''.join(f'<figure><figcaption>{escape(n)}{escape(": " + describe(steps[n])) if steps else ""}</figcaption>'
                           f'<img src="{number}/{escape(n)}.png" alt=""></figure>' for n in card['frames'])
        checks = ''.join(f'<fieldset data-check="{escape(c)}">{escape(c)}<br><label><input type="radio" name="{i}" value="yes"> Yes</label> '
                         f'<label><input type="radio" name="{i}" value="no"> No</label><textarea hidden placeholder="What do you see instead?"></textarea></fieldset>'
                         for i, c in enumerate(card['checks']))
        shown.append(f'<section>{head}<div class="pictures">{pictures}</div><form id="{number}">{checks}<button value="PASS">Record PASS</button> '
                     f'<button value="FAIL">Record FAIL</button><output></output></form></section>')
    return (f'<!doctype html><meta charset="utf-8"><title>Review {escape(receipts.name)}</title><style>{STYLE}</style><header><label>Your name '
            f'<input id="reviewer" autocomplete="off"></label> <small>Recorded with each decision. Leave a card that you cannot judge: it stays pending.</small></header>'
            f'{"".join(shown)}<script>{SCRIPT}</script>')


def serve(receipts, port=0):
    """A server for this machine only, at an address that nobody else knows."""
    token = secrets.token_urlsafe(16)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def answer(self, status, body, mime='text/plain; charset=utf-8'):
            body = body if isinstance(body, bytes) else body.encode()
            self.send_response(status)
            for name, value in {'Content-Type': mime, 'Content-Length': len(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                                'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'"}.items():
                self.send_header(name, str(value))
            self.end_headers()
            self.wfile.write(body)

        def path_parts(self):
            # Another site can't know the token, and can't get here under its own name.
            if self.headers.get('Host') != f'127.0.0.1:{self.server.server_port}':
                return None
            parts = self.path.split('/')
            return parts[2:] if len(parts) > 2 and secrets.compare_digest(parts[1].encode(), token.encode()) else None

        def do_GET(self):
            parts = self.path_parts()
            if parts == ['']:
                return self.answer(200, page(receipts), 'text/html; charset=utf-8')
            if parts and len(parts) == 2 and parts[0].isdecimal():
                cards = groups(receipts)
                group = cards[int(parts[0])] if int(parts[0]) < len(cards) else None
                if group and parts[1] in [frame + '.png' for frame in group['card']['frames']]:
                    return self.answer(200, (group['folders'][0] / parts[1]).read_bytes(), 'image/png')
            self.answer(404, 'not found')

        def do_POST(self):
            if self.path_parts() != ['record'] or self.headers.get('Content-Type') != 'application/json':
                return self.answer(404, 'not found')
            try:
                answers = json.loads(self.rfile.read(int(self.headers['Content-Length'])), object_pairs_hook=unique)
                done = record(groups(receipts)[int(answers['card'])], answers)
            except (ValueError, KeyError, TypeError, IndexError, AttributeError, OSError) as error:
                return self.answer(400, f'Not recorded: {error}')
            self.answer(200, f'Recorded {answers["verdict"]} for {", ".join(f.name for f in done)}.')

    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    return server, f'http://127.0.0.1:{server.server_port}/{token}/'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('receipts', type=Path, help='a directory of captured attempts')
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument('--sheet', type=Path, help='write the cards as Markdown to this file, and serve nothing')
    args = parser.parse_args()
    if not any(args.receipts.glob('*/attempt.json')):
        parser.error('no attempts in ' + str(args.receipts))
    if args.sheet:
        sheet(args.receipts, args.sheet)
    else:
        server, address = serve(args.receipts.resolve(), args.port)
        print('Open ' + address + ' and press Ctrl+C here when you are done.', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
