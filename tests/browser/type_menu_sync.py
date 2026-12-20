"""Optional browser regression: npm run build; python tests/browser/type_menu_sync.py
Requires Python Playwright and Chromium (CHROMIUM_PATH may point to a system binary).
Uses only fresh local IndexedDB data in a temporary browser; no account is used.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import shutil
import threading
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not Path(self.translate_path(self.path)).is_file():
            self.path = '/index.html'
        super().do_GET()

    def log_message(self, *args):
        pass


def sidebar_types(page):
    return page.locator('.sb-type-list > [data-type-id] > .nav-item .nav-label').all_text_contents()


def menu(page):
    page.locator('.sb-new').click()
    return page.locator('.type-create-menu')


def add_type(page, name, from_menu=False):
    if from_menu:
        menu(page).get_by_role('button', name='新增物件類型…', exact=True).click()
    else:
        page.locator('.sb-section [title="新增物件類型"]').click()
    page.locator('.type-editor .te-name').fill(name)
    page.locator('.type-editor').get_by_role('button', name='建立類型', exact=True).click()
    expect(page.locator('.type-editor')).to_have_count(0)
    expect(page.locator('.sb-type-list .nav-label').filter(has_text=re.compile('^' + re.escape(name) + '$'))).to_have_count(1)


def management(page):
    menu(page).get_by_role('button', name='編輯類型', exact=True).click()
    return page.get_by_role('dialog', name='物件類型', exact=True)


def manager_row(manager, name):
    return manager.locator('.type-manager-row').filter(has=manager.page.get_by_title(f'編輯「{name}」', exact=True))


def open_editor_menu(page, query):
    entry = page.locator('.ProseMirror[contenteditable="true"]').last
    entry.click()
    entry.press('Control+End')
    entry.press('Enter')
    page.keyboard.insert_text('[[' + query)
    result = page.locator('.suggest-list')
    expect(result).to_be_visible()
    return result


def assert_editor_types(page, query, expected, day='日記'):
    rows = page.locator('.suggest-list .suggest-label')
    for name in expected:
        label = name if name == day else ('新增 ' if name[0].isascii() else '新增') + f'{name}「{query}」'
        expect(rows.filter(has_text=re.compile('^' + re.escape(label) + '$'))).to_have_count(1)
    all_labels = rows.all_text_contents()
    actual = [label[len('新增'):-(len(query)+2)].strip() if label.startswith('新增') else label
              for label in all_labels if label == day or label.startswith('新增')]
    assert actual == expected, (actual, expected)


def run(browser, url):
    ctx = browser.new_context(locale='zh-HK', viewport={'width': 1280, 'height': 900},
                              reduced_motion='reduce', service_workers='block')
    tests = []
    errors = []
    ctx.route('**/*', lambda route: route.continue_() if urlsplit(route.request.url).netloc == urlsplit(url).netloc else route.abort())
    ctx.set_default_timeout(8000)
    ctx.on('page', lambda p: p.on('pageerror', lambda e: errors.append(str(e))))
    local = ctx.new_page()
    local.goto(url + '/home')
    expect(local.locator('.sb-type-list [data-type-id="page"]')).to_be_visible()
    add_type(local, 'Pages')
    add_type(local, 'My app', from_menu=True)
    original = sidebar_types(local)
    assert original[-2:] == ['Pages', 'My app'] and len(original) > 6
    create = menu(local)
    names = create.locator('.menu-item:has(.menu-type-icon)').evaluate_all(
        "els => els.map(el => el.lastChild.textContent.trim())")
    assert names == original, (names, original)
    tests.append('Create and Object Types both add types, beyond six, with identical names and order')
    create.locator('.menu-item').filter(has_text='筆記').first.click()
    query = 'Local link target'
    popup = open_editor_menu(local, query)
    assert_editor_types(local, query, original)
    tests.append('[[ Create includes the entire registry, in sidebar order')
    other = ctx.new_page()
    other.goto(url + '/home')
    mgr = management(other)
    row = manager_row(mgr, 'My app')
    row.get_by_role('button', name='My app · 上移', exact=True).click()
    expect(mgr.locator('.type-manager-row').nth(len(original)-2).locator('button.menu-item')).to_contain_text('My app')
    row.locator('button.menu-item').click()
    other.locator('.te-name').fill('Renamed type')
    other.locator('.type-editor').get_by_role('button', name='儲存', exact=True).click()
    expect(popup.get_by_text('新增 Renamed type「Local link target」', exact=True)).to_be_visible()
    expect(popup.get_by_text('新增 My app「Local link target」', exact=True)).to_have_count(0)
    expected = original[:-2] + ['Renamed type', 'Pages']
    assert sidebar_types(local) == expected
    assert_editor_types(local, query, expected)
    tests.append('An open [[ Create updates from another tab without a keystroke, including rename and reorder')
    popup.get_by_text('新增 Renamed type「Local link target」', exact=True).click()
    link = local.locator('.olink-title').filter(has_text=query)
    expect(link).to_be_visible()
    local.locator('.sb-type-group').filter(has=local.locator('.nav-label').filter(has_text='Renamed type')).locator('.nav-item').first.click()
    expect(local.locator('main .obj-card-title, main .obj-row-title').filter(has_text=re.compile(re.escape(query) + '$'))).to_be_visible()
    tests.append('Choosing the added link type actually creates and links a note of that type')
    # Deleting a custom type follows the old confirmation/conversion path and updates both menus.
    mgr = management(other)
    manager_row(mgr, 'Renamed type').locator('button.menu-item').click()
    other.locator('.type-editor').get_by_role('button', name='刪除類型', exact=False).click()
    confirm = other.locator('.confirm-modal')
    expect(confirm).to_contain_text('1')
    confirm.get_by_role('button', name='刪除', exact=True).click()
    expect(other.locator('.confirm-modal')).to_have_count(0)
    expect(local.locator('.sb-type-list .nav-label').filter(has_text='Renamed type')).to_have_count(0)
    assert 'Renamed type' not in menu(local).inner_text()
    local.keyboard.press('Escape')
    local.reload()
    expect(local.locator('.sb-type-list .nav-label').filter(has_text='Pages')).to_be_visible()
    assert sidebar_types(local) == original[:-2] + ['Pages']
    local.locator('.sb-type-list [data-type-id="page"] > .nav-item').click()
    expect(local.locator('main .obj-card-title, main .obj-row-title').filter(has_text=re.compile(re.escape(query) + '$'))).to_be_visible()
    tests.append('Deleting and reloading preserve the remaining registry and do not delete the named note')
    # The keyboard palette, inline picker and sidebar use the same localized labels.
    local.keyboard.press('Control+k')
    local.locator('.palette-input input').fill('Local query')
    expect(local.locator('.palette-list').get_by_text('新增 Pages「Local query」', exact=True)).to_be_visible()
    local.keyboard.press('Escape')
    # Switch in the real workspace picker and ensure an empty AI type is immediately visible there only.
    other.locator('.space-picker-button').click()
    other.locator('.space-choice').filter(has_text='AI 工作區').click()
    add_type(other, 'AI only', from_menu=True)
    ai = sidebar_types(other)
    assert 'Pages' not in ai and 'AI only' in ai and 'AI only' not in sidebar_types(local)
    assert menu(other).locator('.menu-item:has(.menu-type-icon)').evaluate_all(
        "els => els.map(el => el.lastChild.textContent.trim())") == ai
    other.keyboard.press('Escape')
    tests.append('AI and personal lists honor visibility and saved order, including a new empty AI type')
    other.locator('.space-picker-button').click()
    other.locator('.space-choice').filter(has_text='我的空間').click()
    expect(other.locator('.sb-type-list .nav-label').filter(has_text='Pages')).to_be_visible()
    # Switch only the viewport, not the data: mobile must show those same custom type rows.
    local.set_viewport_size({'width': 390, 'height': 844})
    local.goto(url + '/home')
    local.locator('.m-nav').get_by_role('button', name='建立', exact=True).click()
    sheet = local.locator('.create-grid')
    expect(sheet.get_by_text('Pages', exact=True)).to_be_visible()
    names = sheet.locator('.create-tile > span:last-child').all_text_contents()
    assert names[:len(original)-1] == original[:-2] + ['Pages'], names
    assert 'AI only' not in names
    sheet.get_by_text('編輯類型', exact=True).click()
    mgr = local.get_by_role('dialog', name='物件類型', exact=True)
    manager_row(mgr, 'Pages').locator('button.menu-item').click()
    local.locator('.te-name').fill('Mobile rename')
    local.get_by_role('button', name='儲存', exact=True).click()
    local.locator('.m-nav').get_by_role('button', name='建立', exact=True).click()
    expect(local.locator('.create-grid').get_by_text('Mobile rename', exact=True)).to_be_visible()
    tests.append('390px Create sheet follows the same order and edits the same registry')
    ctx.close()
    assert not errors, errors
    for check in tests:
        print('PASS:', check)
    print('PASS:', len(tests), 'scenarios; zero browser page errors')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[2] / 'dist'
    assert (root / 'index.html').exists(), 'Build Orbit first: npm run build'
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Site, directory=str(root))) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                chromium = os.environ.get('CHROMIUM_PATH') or shutil.which('chromium')
                browser = p.chromium.launch(executable_path=chromium)
                run(browser, f'http://127.0.0.1:{server.server_port}')
                browser.close()
        finally:
            server.shutdown()
