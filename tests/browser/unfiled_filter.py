"""Check the Unfiled menu in real desktop and phone layouts of the built app.

Run npm run build, then python tests/browser/unfiled_filter.py.
Only synthetic notes in a fresh, offline browser profile are used.
"""
import os
import re
import shutil
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from type_menu_sync import Site

SEED = """async () => {
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('orbit');
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  const tx=db.transaction(['objects','collections','meta'],'readwrite');
  const o=tx.objectStore('objects'), c=tx.objectStore('collections');
  for(const [i,id] of ['one','two','removed'].entries())
    c.put({id:'qa-'+id,typeId:'page',name:'QA folder '+id,order:i,createdAt:1,
           ...(id==='removed'?{deletedAt:2}:{})});
  for(let i=0;i<33;i++){
    // 11 distinct filed notes; last one belongs to two folders. Deleted/orphaned
    // collection IDs and pinning alone must NOT be treated as valid membership.
    const collectionIds=i===0?['qa-one','qa-two']:i<11?['qa-one']:
                        i===11?['qa-removed']:i===12?['qa-orphan']:[];
    o.put({id:'qa-page-'+i,typeId:'page',title:'Fixture '+i,createdAt:1,updatedAt:1,
           content:{type:'doc',content:[{type:'paragraph'}]},props:{},tags:[],collectionIds});
  }
  tx.objectStore('meta').put({key:'pinned',value:['qa-page-13']});
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});
  db.close();
}"""


def check(browser, url, mobile):
    ctx = browser.new_context(locale='zh-HK', is_mobile=mobile, has_touch=mobile,
                              viewport={'width':390 if mobile else 1280,'height':844 if mobile else 800},
                              reduced_motion='reduce', service_workers='block')
    ctx.route('**/*', lambda r:r.continue_() if urlsplit(r.request.url).netloc==urlsplit(url).netloc else r.abort())
    p=ctx.new_page()
    errors=[]
    p.on('pageerror',lambda err:errors.append(str(err)))
    p.goto(url+'/type/page')
    menu=p.get_by_role('button',name=re.compile('^篩選:'))
    expect(menu).to_be_visible()
    p.evaluate(SEED)
    p.reload()
    notes=p.locator('.obj-card-title,.obj-row-title,.obj-table .t-title').filter(has_text=re.compile(r'Fixture \d+$'))
    expect(notes).to_have_count(33)

    def choose(label, capture=False):
        menu.click()
        options=p.get_by_role('listbox',name='篩選',exact=True)
        expect(options).to_have_class(re.compile('menu-select-sheet' if mobile else 'menu-select-list'))
        if capture and os.environ.get('ORBIT_QA_SCREENSHOTS'):
            p.screenshot(path=os.path.join(os.environ['ORBIT_QA_SCREENSHOTS'],
                                           ('phone' if mobile else 'desktop')+'-filter.png'))
        options.get_by_role('option',name=label,exact=True).click()
        expect(options).to_have_count(0)

    choose('未收藏',True)
    expect(menu).to_have_text('未收藏')
    expect(p.locator('.col-unfiled')).to_have_class(re.compile('active'))
    expect(p.locator('.filter-text input')).to_have_count(0)
    for view in p.locator('.segmented button').all():
        view.click()
        expect(notes).to_have_count(22)
        assert {re.search(r'Fixture \d+', title).group() for title in notes.all_text_contents()} == {f'Fixture {i}' for i in range(11,33)}
    expect(notes).to_have_count(22)
    choose('不篩選')
    expect(notes).to_have_count(33)
    expect(menu).to_have_text('不篩選')

    # Selecting from inside a named folder leaves that scope instead of giving
    # an impossible "in this folder AND in no folders" result.
    p.locator('.col-pill').filter(has_text='QA folder one').click()
    expect(notes).to_have_count(11)
    choose('未收藏')
    expect(notes).to_have_count(22)
    p.locator('.col-pill').filter(has_text='QA folder two').click()
    expect(notes).to_have_count(1)
    expect(menu).to_have_text('不篩選')
    p.locator('.col-unfiled').click()
    expect(menu).to_have_text('未收藏')
    choose('標題')
    p.locator('.filter-text input').fill('Fixture 29')
    expect(notes).to_have_count(1)
    choose('未收藏')
    expect(notes).to_have_count(22)
    expect(p.locator('.filter-text input')).to_have_count(0)
    assert not errors,errors
    print('PASS', 'phone sheet' if mobile else 'desktop popover', '33 → 22 → 33, folder scope, chip, title, no page errors')
    ctx.close()


if __name__=='__main__':
    dist=Path(__file__).resolve().parents[2]/'dist'
    assert (dist/'index.html').is_file(),'Build the app first'
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Site,directory=str(dist))) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as pw:
                b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium'))
                for mobile in (False,True):
                    check(b,f'http://127.0.0.1:{server.server_port}',mobile)
                b.close()
        finally:
            server.shutdown()
