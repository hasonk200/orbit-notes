"""Build then run python tests/browser/orbit_references.py. Only fresh local IndexedDB;
no accounts, no external requests. Set ORBIT_QA_SCREENSHOTS to save synthetic evidence.
"""
import os
import shutil
import threading
import time
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright
from type_menu_sync import Site

TARGET = '2481dd13-04b7-44c1-a216-b0f4a89ebf35'
PASTE = """(el, {text,html}) => {
  const data=new DataTransfer(); data.setData('text/plain',text);
  if (html) data.setData('text/html',html);
  el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
}"""
DB = """async (id) => {
  const db=await new Promise((ok,no)=>{const r=indexedDB.open('orbit');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
  const tx=db.transaction(['objects','links']);
  const get=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
  const [note, links]=await Promise.all([get(tx.objectStore('objects').get(id)),get(tx.objectStore('links').getAll())]);db.close();return {note,links};
}"""
SEED = """async target => {
  const db=await new Promise((ok,no)=>{const r=indexedDB.open('orbit');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
  const tx=db.transaction('objects','readwrite'), o=tx.objectStore('objects');
  for(const [id,title,extra] of [[target,'Orbit note',{icon:'✨'}],['qa-source','寫入測試',{}],['qa-private','私密測試',{private:true}],['qa-trash','垃圾桶',{deletedAt:123}]]){
    o.put({id,title,typeId:'page',createdAt:1,updatedAt:1,content:{type:'doc',content:[{type:'paragraph'}]},tags:[],props:{},...extra});
  }
  await new Promise((ok,no)=>{tx.oncomplete=ok;tx.onerror=()=>no(tx.error)});db.close();
}"""
def run(browser, url, mobile):
    ctx=browser.new_context(locale='zh-HK',viewport={'width':390 if mobile else 1280,'height':844 if mobile else 800},
                            is_mobile=mobile,has_touch=mobile,service_workers='block',reduced_motion='reduce')
    ctx.route('**/*',lambda r:r.continue_() if urlsplit(r.request.url).netloc==urlsplit(url).netloc else r.abort())
    page=ctx.new_page()
    errors=[]
    page.on('pageerror', lambda e:errors.append(str(e)))
    page.goto(url+'/home')
    page.wait_for_function("async()=> (await indexedDB.databases()).some(x=>x.name==='orbit'&&x.version>0)")
    page.evaluate(SEED,TARGET)
    page.goto(url+'/o/qa-source')
    editor=page.locator('.ProseMirror[contenteditable="true"]').last
    expect(editor).to_be_visible()
    editor.click()
    editor.evaluate(PASTE,{'text':'今日支出：收據 #支出','html':'<p><strong>今日支出</strong>：<a href="https://bank.example"><em>收據</em></a> #支出</p>'})
    expect(editor.locator('strong')).to_have_text('今日支出')
    expect(editor.locator('a[href="https://bank.example"] em')).to_have_text('收據')
    expect(editor.locator('.tag-chip')).to_have_text('#支出')
    editor.press('Control+a');editor.press('Backspace')
    editor.evaluate(PASTE,{'text':'筆記：[[unknown]]','html':'<p><strong>筆記</strong>：[[unknown]]</p>'})
    expect(editor.locator('strong')).to_have_text('筆記')
    expect(editor).to_contain_text('[[unknown]]')
    editor.press('Control+a');editor.press('Backspace')
    editor.evaluate(PASTE,{'text':r'原文 \#支出 \@2028-02-29 \[[qa-private]]','html':r'<p><em>原文</em> \#支出 \@2028-02-29 \[[qa-private]]</p>'})
    expect(editor.locator('em')).to_have_text('原文')
    expect(editor).to_contain_text('原文 #支出 @2028-02-29 [[qa-private]]')
    expect(editor.locator('.tag-chip,.date-chip,.olink-pill')).to_have_count(0)
    editor.press('Control+a');editor.press('Backspace')
    editor.evaluate(PASTE,{'text':'外來 #支出','html':"<p data-pm-slice='1 1 []'><strong>外來</strong> #支出</p>"})
    expect(editor.locator('strong')).to_have_text('外來')
    expect(editor.locator('.tag-chip')).to_have_text('#支出')
    editor.press('Control+a');editor.press('Backspace')
    # Real copy handler tags Orbit clipboard: escaped literal text must not become a chip when re-pasted.
    editor.evaluate(PASTE,{'text':r'\#支出','html':None})
    expect(editor).to_have_text('#支出')
    editor.press('Control+a')
    own=editor.evaluate('''el=>{const d=new DataTransfer();el.dispatchEvent(new ClipboardEvent('copy',{clipboardData:d,bubbles:true,cancelable:true}));return {text:d.getData('text/plain'),html:d.getData('text/html')}}''')
    assert 'data-orbit-clipboard="1"' in own['html'],own
    editor.press('Backspace');editor.evaluate(PASTE,own)
    expect(editor).to_have_text('#支出')
    expect(editor.locator('.tag-chip')).to_have_count(0)
    editor.press('Control+a');editor.press('Backspace')
    text=f'筆記：[[{TARGET}|刻意過期的別名]]，#支出 @2028-02-29'
    editor.evaluate(PASTE,{'text':text,'html':None})
    pill=editor.locator('.olink-pill')
    expect(pill).to_have_count(1)
    expect(pill.locator('.olink-icon')).to_have_text('✨')
    expect(pill.locator('.olink-title')).to_have_text('Orbit note')
    expect(editor.locator('.tag-chip')).to_have_text('#支出')
    expect(editor.locator('.date-chip')).to_have_count(1)
    expect(editor).not_to_contain_text(TARGET)
    editor.press('End');editor.press('Enter')
    editor.evaluate(PASTE,{'text':'[[qa-private]] [[qa-missing]] [[qa-trash]]','html':None})
    expect(editor.locator('.olink-pill').filter(has_text='私密測試')).to_have_count(1)
    expect(editor).to_contain_text('[[qa-missing]] [[qa-trash]]')
    expect(page.locator('.suggest-list')).to_have_count(0)
    editor.press('End');editor.press('Enter')
    expect(editor.locator('.olink-pill')).to_have_count(2)
    editor.evaluate(PASTE,{'text':'記錄：#收據','html':'<ul><li><strong>記錄：</strong>#收據</li></ul>'})
    expect(editor.locator('ul li .tag-chip')).to_have_text('#收據')
    expect(editor.locator('ul li strong')).to_have_text('記錄：')
    # The editor commits after its debounce; poll actual IndexedDB, not a truthy Promise.
    until=time.monotonic()+8
    while True:
        saved=page.evaluate(DB,'qa-source')
        if '收據' in saved['note']['tags'] or time.monotonic()>=until: break
        time.sleep(.05)
    assert sorted(saved['note']['tags'])==sorted(['支出','收據']),saved['note']
    assert {x['toId'] for x in saved['links'] if x['fromId']=='qa-source'}=={TARGET,'qa-private'}
    page.reload()
    pill=editor.locator('.olink-pill').filter(has_text='Orbit note')
    expect(pill.locator('.olink-title')).to_have_text('Orbit note')
    if out:=os.environ.get('ORBIT_QA_SCREENSHOTS'):
        Path(out).mkdir(parents=True,exist_ok=True)
        page.screenshot(path=str(Path(out)/('mobile.png' if mobile else 'desktop.png')))
    editor.locator('.olink-pill').filter(has_text='私密測試').click()
    expect(page).to_have_url(url+'/o/qa-private')
    page.locator('.backlink-title').filter(has_text='寫入測試').click()
    pill.click()
    expect(page).to_have_url(url+'/o/'+TARGET)
    expect(page.locator('.backlink-title').filter(has_text='寫入測試')).to_have_count(1)
    page.locator('.backlink-title').filter(has_text='寫入測試').click()
    expect(page).to_have_url(url+'/o/qa-source')
    editor.locator('.tag-chip').filter(has_text='#支出').click()
    expect(page).to_have_url(url+'/tags/%E6%94%AF%E5%87%BA')
    expect(page.get_by_text('寫入測試',exact=True).last).to_be_visible()
    assert not errors,errors
    print('PASS', '390x844' if mobile else '1280x800', 'paste → render native chips → persist/index → reload → open target')
    ctx.close()

if __name__=='__main__':
    dist=Path(__file__).resolve().parents[2]/'dist'
    assert (dist/'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Site,directory=str(dist))) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium'))
                for mobile in (False,True):
                    run(browser,f'http://127.0.0.1:{server.server_port}',mobile)
                browser.close()
        finally: server.shutdown()
