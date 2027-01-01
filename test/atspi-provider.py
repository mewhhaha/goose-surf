"""The AT-SPI provider of tools/webdriver.mjs, as an assistive technology sees it.

Reads the browser with libatspi over an accessibility bus that only this test
has. Needs dbus-daemon, at-spi2-core and PyGObject with Atspi 2.0. KS_HOST
names a native host; without it the Node host runs.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import import_module
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
from threading import Thread
import time
import unittest
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
aamtest = import_module('wpt-aamtest')
TOOL = ROOT / 'tools/webdriver.mjs'
NATIVE = os.environ.get('KS_HOST')
HOST = ['--host', 'native', '--program', NATIVE] if NATIVE else ['--host', 'node']

PAGES = {
    '/main': '''<!doctype html><html lang=en><title>Main</title><style>body{margin:0}#far{position:absolute;top:3000px}</style>
      <p id=words>A&#x1F600;b word. Second one. <a id=link href="/next">link</a> tail</p>
      <table id=table><caption>cap</caption><tr><th id=h1>H1<th id=h2>H2<th id=h3 colspan=2>H34<tr><th scope=row>R<td id=c1 rowspan=2>c1<td id=c2>c2<td>c3<tr><td>d1<td>d2<td>d3</table>
      <input id=field value="a&#x1F600;bcd"><input id=fixed value=zz readonly><input id=secret type=password value=open><input id=count type=number value=5><input type=range id=range value=30 aria-labelledby=words><div id=rich contenteditable>hello <b>big</b> world</div>
      <button id=press aria-keyshortcuts="Alt+P" onclick="this.textContent='pressed'">Press</button><button id=ask onclick="alert('hi')">ask</button><button id=off disabled>no</button>
      <div role=listbox id=list><div role=option aria-selected=true id=one>one</div><div role=option aria-selected=false id=two>two</div></div>
      <div role=checkbox id=check aria-checked=false aria-invalid=spelling>check</div><div id=far role=note>far</div>
      <details id=shut><summary>More</summary>hidden</details>
      <iframe id=frame width=300 height=100 srcdoc="<title>Inner</title><body style='margin:0'><button id=inner style='position:absolute;left:10px;top:5px;width:50px;height:20px'>in</button>"></iframe>''',
    '/next': '<!doctype html><title>Next</title><p id=words>next',
}


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGES.get(self.path, '').encode()
        self.send_response(200 if body else 404)
        self.send_header('content-type', 'text/html; charset=utf-8')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Driver:
    def __init__(self, origin, *options):
        self.process = subprocess.Popen(['node', TOOL, *HOST, '--fixture-origin', origin, *options], stdout=subprocess.PIPE, text=True)
        self.url = self.process.stdout.readline().split()[-1].rstrip('/')
        self.session = None

    def send(self, method, path, body=None):
        request = Request(f'{self.url}{path}', method=method, data=None if body is None else json.dumps(body).encode(), headers={'content-type': 'application/json'})
        return json.load(urlopen(request, timeout=30))['value']

    def start(self):
        self.session = self.send('POST', '/session', dict(capabilities={}))['sessionId']

    def on(self, method, path, body=None):
        return self.send(method, f'/session/{self.session}{path}', body)

    def run(self, script):
        return self.on('POST', '/execute/sync', dict(script=script, args=[]))

    def end(self):
        self.send('DELETE', f'/session/{self.session}')
        self.session = None

    def close(self):
        self.process.send_signal(signal.SIGTERM)
        self.process.wait(20)
        self.process.stdout.close()


def states(node):
    return {state.value_nick for state in node.get_state_set().get_states()}


def walk(node):
    yield node
    for index in range(node.get_child_count()):
        yield from walk(node.get_child_at_index(index))


def applications():
    desktop = Atspi.get_desktop(0)
    return [desktop.get_child_at_index(i) for i in range(desktop.get_child_count())]


def attributes(node):
    """An object's attributes, or none when it has gone. Some versions of libatspi raise an error then."""
    try:
        return node.get_attributes() or {}
    except GLib.Error:
        return {}


def until(ready, what, seconds=10):
    stop = time.monotonic() + seconds
    while not (found := ready()):
        assert time.monotonic() < stop, what
        time.sleep(0.02)
    return found


def place(rect):
    return rect.x, rect.y, rect.width, rect.height


class Refusals(unittest.TestCase):
    def test_nothing_is_on_the_bus_unless_asked_for(self):
        driver = Driver(ORIGIN)
        try:
            driver.start()
            self.assertEqual(applications(), [])
            driver.end()
        finally:
            driver.close()

    def test_only_a_bus_of_this_machine(self):
        for address in ('tcp:host=127.0.0.1,port=9', 'unixexec:path=/bin/true', ''):
            said = subprocess.run(['node', TOOL, *HOST, '--fixture-origin', ORIGIN, '--accessibility-bus', address], capture_output=True, text=True, timeout=30)
            self.assertNotEqual(said.returncode, 0)
            self.assertIn('not the address of a bus on this machine', said.stderr)
            self.assertNotIn('listening', said.stdout)


class Provider(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = Driver(ORIGIN, '--accessibility-bus', os.environ['AT_SPI_BUS_ADDRESS'])
        cls.addClassCleanup(cls.driver.close)
        cls.driver.start()

    def setUp(self):
        self.driver.on('POST', '/url', dict(url=ORIGIN + '/main'))
        [self.app] = applications()
        self.document = self.app.get_child_at_index(0).get_child_at_index(0)

    def node(self, name):
        return next(node for node in walk(self.document) if node.get_attributes().get('id') == name)

    def test_the_application_and_its_documents(self):
        self.assertEqual([self.app.get_name(), self.app.get_role_name(), self.app.get_toolkit_name()], ['goose-surf', 'application', 'Goose Surf'])
        window = self.app.get_child_at_index(0)
        self.assertEqual([window.get_role_name(), window.get_name()], ['frame', 'Main'])
        self.assertIn('active', states(window))
        self.assertEqual(Atspi.Document.get_document_attributes(self.document), {'DocURL': ORIGIN + '/main', 'Title': 'Main'})
        self.assertEqual(Atspi.Document.get_locale(self.document), 'en')
        inner = self.node('frame').get_child_at_index(0)
        self.assertEqual([inner.get_role_name(), inner.get_name(), Atspi.Document.get_document_attributes(inner)['DocURL']], ['document web', 'Inner', 'about:srcdoc'])

    def test_roles_states_attributes_and_relations(self):
        # The numbers are libatspi's own where it knows the name.
        said = subprocess.run(['node', '--input-type=module', '-e', f'import {{ ROLES, STATES, RELATIONS }} from {json.dumps(str(ROOT / "tools/atspi/mapping.mjs"))}; console.log(JSON.stringify([ROLES, STATES, RELATIONS]))'],
                              capture_output=True, text=True, check=True).stdout
        for enum, names in zip((Atspi.Role, Atspi.StateType, Atspi.RelationType), json.loads(said)):
            known = {name: number for name, number in names.items() if hasattr(enum, name)}
            self.assertGreater(len(known), 20)
            self.assertEqual({name: int(getattr(enum, name)) for name in known}, known)
        seen = {name: node.get_role_name() for node in walk(self.document) if (name := node.get_attributes().get('id'))}
        self.assertEqual(seen | {'press': 'button'}, seen | {
            'words': 'paragraph', 'link': 'link', 'table': 'table', 'h1': 'column header', 'c1': 'table cell', 'field': 'entry', 'secret': 'password text', 'range': 'slider',
            'press': 'button', 'list': 'list box', 'one': 'list item', 'check': 'check box', 'far': 'comment', 'shut': 'panel', 'frame': 'internal frame', 'inner': seen['press']})
        self.assertLessEqual({'enabled', 'sensitive', 'focusable', 'editable', 'single-line', 'showing', 'visible'}, states(self.node('field')))
        self.assertFalse({'enabled', 'sensitive', 'focusable'} & states(self.node('off')))
        self.assertLessEqual({'checkable', 'invalid-entry'}, states(self.node('check')))
        self.assertEqual(Atspi.Text.get_text_attribute_value(self.node('check'), 0, 'invalid'), 'spelling')
        self.assertEqual(self.node('list').get_attributes(), {'id': 'list', 'tag': 'div', 'xml-roles': 'listbox'})
        [relation] = self.node('range').get_relation_set()
        self.assertEqual([relation.get_relation_type(), relation.get_target(0).get_attributes()['id']], [Atspi.RelationType.LABELLED_BY, 'words'])
        [relation] = self.node('words').get_relation_set()
        self.assertEqual([relation.get_relation_type(), relation.get_target(0).get_attributes()['id']], [Atspi.RelationType.LABEL_FOR, 'range'])

    def test_text_and_links(self):
        words, text = self.node('words'), Atspi.Text
        self.assertEqual([text.get_character_count(words), text.get_text(words, 0, -1), text.get_text(words, 1, 3)], [28, 'A\U0001f600b word. Second one. \ufffc tail', '\U0001f600b'])
        part = text.get_string_at_offset(words, 4, Atspi.TextGranularity.WORD)
        self.assertEqual([part.content, part.start_offset, part.end_offset], ['word. ', 4, 10])
        # No guess where the browser can't tell.
        for ask in (lambda: text.get_string_at_offset(words, 4, Atspi.TextGranularity.LINE), lambda: text.get_character_extents(words, 0, Atspi.CoordType.WINDOW)):
            self.assertRaises(GLib.Error, ask)
        link = Atspi.Hypertext.get_link(words, 0)
        self.assertEqual([Atspi.Hypertext.get_n_links(words), link.get_uri(0), link.get_start_index(), link.get_end_index()], [1, ORIGIN + '/next', 22, 23])
        self.assertEqual(link.get_object(0).get_attributes()['id'], 'link')
        self.assertEqual([text.get_text(self.node('secret'), 0, -1), text.get_text(self.node('shut'), 0, -1)], ['\u2022' * 4, '\ufffc'])

    def test_editing(self):
        field, text, edit = self.node('field'), Atspi.Text, Atspi.EditableText
        self.driver.run("window.log = []; field.oninput = event => log.push(event.inputType, event.isTrusted)")
        self.assertTrue(text.set_selection(field, 0, 1, 3))
        self.assertEqual(self.driver.run('return [field.selectionStart, field.selectionEnd]'), [1, 4])
        self.assertTrue(edit.insert_text(field, 2, 'XY', 2))
        self.assertTrue(edit.delete_text(field, 0, 2))
        self.assertEqual([self.driver.run('return field.value'), text.get_text(field, 0, -1)], ['XYbcd', 'XYbcd'])
        self.assertTrue(edit.set_text_contents(field, 'new'))
        self.assertEqual(self.driver.run('return [field.value, log[0], log[1]]'), ['new', 'insertText', True])
        self.assertIsNone(self.node('fixed').get_editable_text_iface())
        self.assertTrue(edit.set_text_contents(self.node('count'), '12'))
        self.assertEqual([self.driver.run('return count.value'), text.get_text(self.node('count'), 0, -1)], ['12', '12'])
        rich = self.node('rich')
        # Its offsets aren't the DOM's with an element in between.
        self.assertFalse(edit.insert_text(rich, 1, '!', 1))
        self.assertTrue(edit.set_text_contents(rich, 'plain'))
        self.assertTrue(edit.insert_text(rich, 1, '!', 1))
        self.assertEqual(self.driver.run('return rich.innerHTML'), 'p!lain')

    def test_actions_values_and_places(self):
        press = self.node('press')
        self.assertEqual([Atspi.Action.get_n_actions(press), Atspi.Action.get_action_name(press, 0), Atspi.Action.get_key_binding(press, 0)], [1, 'click', 'Alt+P'])
        self.assertTrue(Atspi.Action.do_action(press, 0))
        self.assertEqual(press.get_name(), 'pressed')
        value, control = self.node('range'), Atspi.Value
        self.assertEqual([control.get_minimum_value(value), control.get_maximum_value(value), control.get_current_value(value)], [0, 100, 30])
        self.assertTrue(control.set_current_value(value, 7))
        self.assertEqual([self.driver.run('return range.value'), control.get_current_value(value)], ['7', 7])
        rect = self.driver.run('const r = press.getBoundingClientRect(); return [Math.floor(r.x), Math.floor(r.y)]')
        self.assertEqual(list(place(Atspi.Component.get_extents(press, Atspi.CoordType.WINDOW))[:2]), rect)
        inner = self.node('inner')
        x, y, width, height = place(Atspi.Component.get_extents(inner, Atspi.CoordType.WINDOW))
        self.assertEqual([place(Atspi.Component.get_extents(inner, Atspi.CoordType.PARENT))[2:], (width, height)], [(50, 20)] * 2)
        self.assertEqual(Atspi.Component.get_accessible_at_point(self.document, x + 5, y + 5, Atspi.CoordType.WINDOW).get_name(), 'in')
        self.assertTrue(Atspi.Component.grab_focus(press))
        self.assertEqual(self.driver.run('return document.activeElement.id'), 'press')
        self.assertIn('focused', states(press))
        far = self.node('far')
        self.assertNotIn('showing', states(far))
        self.assertTrue(Atspi.Component.scroll_to(far, Atspi.ScrollType.ANYWHERE))
        self.assertIn('showing', states(far))

    def test_a_place_that_has_no_number_on_the_bus(self):
        self.driver.run("far.style.left = '1e10px'; far.style.width = '1e10px'")
        try:
            Atspi.Component.get_extents(self.node('far'), Atspi.CoordType.WINDOW)
        except GLib.Error:
            pass
        # Whatever it says of that, it goes on.
        self.assertEqual(self.node('press').get_name(), 'Press')

    def test_tables_and_selection(self):
        table, cells = self.node('table'), Atspi.TableCell
        grid = [[Atspi.Table.get_accessible_at(table, row, column).get_name() for column in range(4)] for row in range(3)]
        self.assertEqual([Atspi.Table.get_n_rows(table), Atspi.Table.get_n_columns(table), grid], [3, 4, [['H1', 'H2', 'H34', 'H34'], ['R', 'c1', 'c2', 'c3'], ['d1', 'c1', 'd2', 'd3']]])
        span = cells.get_row_column_span(self.node('c1'))
        self.assertEqual([span.row, span.column, span.row_span, span.column_span], [1, 1, 2, 1])
        self.assertEqual([[cell.get_name() for cell in heads] for heads in (cells.get_column_header_cells(self.node('c2')), cells.get_row_header_cells(self.node('c2')))], [['H34'], ['R']])
        box, select = self.node('list'), Atspi.Selection
        self.assertEqual([select.get_n_selected_children(box), select.get_selected_child(box, 0).get_name(), select.is_child_selected(box, 1)], [1, 'one', False])
        # Core-AAM has every method that would change a selection return false.
        self.assertFalse(select.select_child(box, 1) or select.select_all(box) or select.clear_selection(box) or select.deselect_child(box, 0))
        self.assertEqual(self.driver.run('return one.ariaSelected'), 'true')

    def test_events(self):
        heard, loop = [], GLib.MainContext.default()

        def hear(event):
            # What it is about may have gone since, or have no attributes.
            try:
                heard.append((event.type, attributes(event.source).get('id') or event.source.get_role_name(), event.detail1))
            except GLib.Error:
                pass

        def expect(*wanted):
            def ready():
                while loop.iteration(False):
                    pass
                return set(wanted) <= set(heard)
            until(ready, f'{wanted} not in {heard}')
            heard.clear()

        listener = Atspi.EventListener.new(hear)
        for kind in ('object:state-changed', 'object:property-change', 'object:text-changed', 'object:selection-changed', 'object:children-changed', 'document:load-complete'):
            listener.register(kind)
        try:
            self.assertNotIn('checked', states(self.node('check')))
            self.driver.run("check.ariaChecked = 'true'")
            expect(('object:state-changed:checked', 'check', 1))
            self.assertIn('checked', states(self.node('check')))
            self.driver.run("one.ariaSelected = 'false'; two.ariaSelected = 'true'")
            expect(('object:state-changed:selected', 'one', 0), ('object:state-changed:selected', 'two', 1), ('object:selection-changed', 'list', 0))
            # By the page itself, a while after the driver's last command.
            self.driver.run("setTimeout(() => { document.title = 'Later'; words.firstChild.data = 'B'; press.setAttribute('aria-label', 'L'); far.remove() }, 300)")
            expect(('object:property-change:accessible-name', 'frame', 0), ('object:text-changed:insert', 'words', 0), ('object:property-change:accessible-name', 'press', 0))
            self.driver.on('POST', '/url', dict(url=ORIGIN + '/next'))
            expect(('object:children-changed:add', 'frame', 0), ('document:load-complete', 'document web', 0))
        finally:
            for kind in ('object:state-changed', 'object:property-change', 'object:text-changed', 'object:selection-changed', 'object:children-changed', 'document:load-complete'):
                listener.deregister(kind)

    def test_a_prompt_does_not_hold_it_up(self):
        ask, press = self.node('ask'), self.node('press')
        begun = time.monotonic()
        self.assertTrue(Atspi.Action.do_action(ask, 0))
        self.assertEqual(self.driver.on('GET', '/alert/text'), 'hi')
        # It tells what it knew before.
        self.assertEqual(press.get_name(), 'Press')
        self.assertLess(time.monotonic() - begun, 5)
        self.driver.on('POST', '/alert/accept', {})

    def test_what_goes_away(self):
        press = self.node('press')
        self.assertEqual(attributes(press)['id'], 'press')
        self.driver.on('POST', '/url', dict(url=ORIGIN + '/next'))
        self.assertEqual(attributes(press), {})
        handle = self.driver.on('POST', '/window/new', dict(type='tab'))['handle']
        self.assertEqual(self.app.get_child_count(), 2)
        self.driver.on('POST', '/window', dict(handle=handle))
        self.assertEqual(['active' in states(self.app.get_child_at_index(i)) for i in range(2)], [False, True])
        self.driver.on('DELETE', '/window')
        self.driver.end()
        self.assertEqual(self.app.get_child_count(), 0)
        self.driver.start()
        self.assertEqual(self.app.get_child_count(), 1)


if __name__ == '__main__':
    site = ThreadingHTTPServer(('127.0.0.1', 0), Site)
    Thread(target=site.serve_forever, daemon=True).start()
    ORIGIN = f'http://127.0.0.1:{site.server_address[1]}'
    with aamtest.private_bus() as environment:
        os.environ.clear()
        os.environ.update(environment)
        import gi
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi, GLib
        ended = unittest.main(exit=False, warnings='ignore').result
    site.shutdown()
    sys.exit(not ended.wasSuccessful())
