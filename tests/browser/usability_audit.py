"""Functional regression against the built app. npm run build; python tests/browser/usability_audit.py
Uses disposable local IndexedDB fixtures, no account, and blocks all external requests.
CHROMIUM_PATH can point to a system Chromium; otherwise uses Playwright's installed Chromium.
"""
from datetime import datetime, timezone
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import os
import re
import shutil
import threading
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from type_menu_sync import Site

DAY = '2026-12-20'
FIXED = datetime(2026, 12, 20, 17, tzinfo=timezone.utc)

# Set up an ordinary note graph, including tasks in their source documents. UI actions
# subsequently exercise the same IndexedDB/save/index path as edits from the app.
SEED = """async () => {
  const db = await new Promise((yes,no)=>{const r=indexedDB.open('orbit'); r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error)});
  const tx=db.transaction(['objects','tasks','links'],'readwrite');
  const os=tx.objectStore('objects'), ts=tx.objectStore('tasks'), ls=tx.objectStore('links');
  const stamp=Date.parse('2026-12-20T17:00:00Z'), day='2026-12-20';
  const para = (s) => ({type:'paragraph',content:s?[{type:'text',text:s}]:[]});
  const note = (id,title,body='',extra={}) => {
    const o={id,title,typeId:'page',createdAt:stamp,updatedAt:stamp,tags:[],props:{},content:{type:'doc',content:[para(body)]},...extra};
    os.put(o); return o;
  };
  note('daily-'+day,'Diary Personal Fixture','同日個人測試 private diary body',{typeId:'daily',dailyDate:day});
  note('ai-log-'+day,'Diary AI Fixture','同日人工測試 AI log body',{typeId:'ai-log',space:'ai',dailyDate:day});
  for(let i=0;i<16;i++) note('page-hit-'+i,'搜尋分頁 '+String(i+1).padStart(2,'0'));
  for(let i=0;i<3;i++) note('ai-hit-'+i,'搜尋分頁 AI '+i,'',{space:'ai'});
  note('project-a','ChatGPT Fixture','',{typeId:'project',createdAt:stamp-20*86400000});
  note('project-b','Other Project Fixture','',{typeId:'project',createdAt:stamp-20*86400000});
  note('project-empty','Empty Fixture','',{typeId:'project',createdAt:stamp-90*86400000});
  note('selected-note','Scoped note ABC','',{createdAt:stamp+2*86400000});
  note('other-note','Unrelated note XYZ','',{createdAt:stamp+2*86400000});
  const taskOwner=note('task-owner','Fixture Work','',{createdAt:stamp-70*86400000});
  const nodes=[];
  function task (id,text,due,ctx='project-a') {
    const attrs={checked:false,taskId:id,due,status:'not_started',kind:'task',contextId:ctx};
    nodes.push({type:'taskItem',attrs,content:[para(text)]});
    ts.put({id,objectId:'task-owner',contextId:ctx,text,due,kind:'task',explicitKind:'task',done:false,status:'not_started',createdAt:stamp,updatedAt:stamp});
  }
  for(let i=0;i<10;i++) task('late-'+i,'Old task '+String(i).padStart(2,'0'),'2026-12-01');
  task('now','Due today item',day);task('next','Due tomorrow item','2026-12-21');
  task('end','Day seven item','2026-12-26');task('outside','Day eight item','2026-12-27');
  task('other','Other project task',day,'project-b');
  taskOwner.content.content.push({type:'taskList',content:nodes});os.put(taskOwner);
  for(const [a,b] of [['project-a','selected-note'],['other-note','project-b'],['task-owner','project-a']]) {
    const r=os.get(a);
    r.onsuccess=()=>{const o=r.result;o.content.content.push({type:'paragraph',content:[{type:'objectLink',attrs:{id:b,label:b}}]});os.put(o)};
    ls.put({id:a+'-'+b,fromId:a,toId:b,source:'content'});
  }
  note('trashed-me','Personal trash fixture','',{deletedAt:stamp-1234});
  note('trashed-ai','AI trash fixture','',{space:'ai',deletedAt:stamp-1234});
  await new Promise((yes,no)=>{tx.oncomplete=yes;tx.onerror=()=>no(tx.error);tx.onabort=()=>no(tx.error)}); db.close();
}"""


def goto(p, url, path):
    p.goto(url+path, wait_until='domcontentloaded')


def option(p, trigger, name):
    trigger.click()
    p.get_by_role('option', name=name, exact=True).click()


def scope(p, name):
    option(p, p.locator('.diary-project'), name)


def search(p, query, all_spaces=False):
    p.locator('.sb-search').click()
    p.locator('.palette-input input').fill(query)
    if all_spaces:
        p.locator('.palette-scope').get_by_role('button',name='All',exact=True).click()


def row(p, title):
    return p.locator('.palette-item').filter(has=p.locator('.palette-label', has_text=re.compile('^'+re.escape(title)+'$')))


def run_desktop(p, url):
    # Actual global command, task list, status board, sidebar diary and Trash surfaces.
    search(p, '同日人工測試', True)
    row(p,'Diary AI Fixture').click()
    expect(p.locator('.obj-editor .ProseMirror')).to_contain_text('AI log body')
    expect(p).to_have_url(re.compile('/o/ai-log-'+DAY))
    p.evaluate("localStorage.setItem('orbit-space','ai')")
    goto(p,url,'/home')
    search(p,'同日個人測試',True)
    row(p,'Diary Personal Fixture').click()
    editor=p.locator('.obj-editor .ProseMirror')
    expect(editor).to_contain_text('private diary body')
    expect(p).to_have_url(re.compile('/o/daily-'+DAY))
    editor.click(); p.keyboard.press('Control+End'); p.keyboard.insert_text(' PRIVATE-EDIT')
    # Navigate using the app so pending drafts are flushed before reopening the notes.
    search(p,'同日人工測試',True)
    row(p,'Diary AI Fixture').click()
    expect(p.locator('.obj-editor .ProseMirror')).not_to_contain_text('PRIVATE-EDIT')
    search(p,'同日個人測試',True)
    row(p,'Diary Personal Fixture').click(modifiers=['Alt'])
    expect(p.locator('.pane-split .obj-editor .ProseMirror')).to_contain_text('PRIVATE-EDIT')
    p.get_by_title('Close split view',exact=True).click()
    tabcount=p.locator('.tab-item').count()
    search(p,'同日個人測試',True)
    row(p,'Diary Personal Fixture').click(modifiers=['Control'])
    expect(p.locator('.tab-item')).to_have_count(tabcount+1)
    expect(p.locator('.pane-main .obj-editor .ProseMirror')).to_contain_text('AI log body')
    p.locator('.tab-item').filter(has_text='Diary Personal Fixture').last.locator('.tab-main').click()
    expect(p.locator('.pane-main .obj-editor .ProseMirror')).to_contain_text('PRIVATE-EDIT')
    print('PASS exact notes across spaces, same day, edit isolation, split, and background tab',flush=True)
    p.evaluate("localStorage.removeItem('orbit-space')")
    goto(p,url,'/home')
    search(p,'搜尋分頁')
    hits=p.locator('.palette-label').filter(has_text=re.compile('^搜尋分頁'))
    expect(hits).to_have_count(12)
    first=hits.all_text_contents()
    more=row(p,'Show 4 more results (12 of 16)')
    more.focus(); p.keyboard.press('Enter')
    expect(hits).to_have_count(16)
    assert hits.all_text_contents()[:12]==first
    p.locator('.palette-scope').get_by_role('button',name='All',exact=True).click()
    expect(hits).to_have_count(12);row(p,'Show 7 more results (12 of 19)').click()
    expect(hits).to_have_count(19)
    selected=hits.last.inner_text(); row(p,selected).click()
    expect(p).to_have_url(re.compile('/o/(page|ai)-hit-'))
    print('PASS Chinese ranked search expands beyond twelve in each scope and opens the last hit',flush=True)

    goto(p,url,'/home'); p.locator('.sb-nav .nav-label').get_by_text('Diary',exact=True).click()
    agenda=p.locator('.upcoming')
    expect(agenda).to_be_visible()
    for label in ['Due today item','Due tomorrow item','Day seven item']:
        expect(agenda.get_by_text(label,exact=True)).to_be_visible()
    expect(agenda.get_by_text('Day eight item',exact=True)).to_have_count(0)
    expect(agenda.get_by_text('Old task 00',exact=True)).to_have_count(0)
    agenda.get_by_text('Overdue (10)',exact=True).click()
    expect(agenda.get_by_text('Old task 00',exact=True)).to_be_visible()
    print('PASS seven local dates, next tasks not displaced by ten overdue entries; overdue still accessible',flush=True)

    def rename(trigger, text):
        trigger.dblclick()
        edit=p.locator('input.tcard-edit:visible')
        edit.fill(text)
        edit.dispatch_event('compositionstart',{'data':'中'})
        edit.evaluate("""el=>{
          el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:13,bubbles:true}));
          el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true}));}""")
        expect(edit).to_be_visible()
        edit.dispatch_event('compositionend',{'data':'中文'})
        edit.evaluate("el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true}))")
        expect(edit).to_be_visible()
        edit.press('Enter');expect(edit).to_have_count(0)
    rename(agenda.locator('.task-row-text').get_by_text('Due today item',exact=True),'候選字確認')
    expect(agenda.get_by_text('候選字確認',exact=True)).to_be_visible()
    goto(p,url,'/tasks')
    card=p.locator('.tcard-title').filter(has_text='候選字確認')
    rename(card,'看板中文完成')
    expect(p.locator('.tcard-title').filter(has_text='看板中文完成')).to_be_visible()
    p.reload()
    expect(p.locator('.tcard-title').filter(has_text='看板中文完成')).to_be_visible()
    print('PASS Chinese composition, IME Enter/Escape and keyCode 229, subsequent Enter/save in both rename controls',flush=True)

    goto(p,url,'/home');p.locator('.sb-nav .nav-label').get_by_text('Diary',exact=True).click()
    scope(p,'ChatGPT Fixture')
    expect(p.locator('.upcoming')).not_to_contain_text('Other project task')
    expect(p.locator('.upcoming')).to_contain_text('看板中文完成')
    for mode,area in [('week','.cal-days'),('three','.cal-days'),('day','.cal-day-main'),('month','.month-grid')]:
        goto(p,url,'/calendar?mode='+mode+'&date=2026-12-22')
        exp=p.locator(area)
        expect(p.locator('.diary-project')).to_contain_text('ChatGPT Fixture')
        expect(exp).to_contain_text('Scoped note ABC')
        expect(exp).not_to_contain_text('Unrelated note XYZ')
    scope(p,'Empty Fixture')
    expect(p.locator('.month-grid')).not_to_contain_text('Scoped note ABC')
    expect(p.get_by_text('No items for this project this month.',exact=True)).to_be_visible()
    scope(p,'Other Project Fixture')
    expect(p.locator('.month-grid')).to_contain_text('Unrelated note XYZ')
    expect(p.locator('.month-grid')).not_to_contain_text('Scoped note ABC')
    # A new tab can delete or rename a project while this view is stored on device.
    p.evaluate("""async()=>{const db=await new Promise(res=>{const r=indexedDB.open('orbit');r.onsuccess=()=>res(r.result)});
      const tx=db.transaction('objects','readwrite'), st=tx.objectStore('objects'), r=st.get('project-b');
      r.onsuccess=()=>st.put({...r.result,deletedAt:Date.now()}); await new Promise(res=>tx.oncomplete=res);db.close()}""")
    p.reload()
    expect(p.locator('.diary-project')).to_contain_text('Unavailable project')
    expect(p.locator('.month-grid')).not_to_contain_text('Unrelated note XYZ')
    p.evaluate("""async()=>{const db=await new Promise(res=>{const r=indexedDB.open('orbit');r.onsuccess=()=>res(r.result)});
      const tx=db.transaction('objects','readwrite'), st=tx.objectStore('objects'), r=st.get('project-b');
      r.onsuccess=()=>st.put({...r.result,deletedAt:null,title:'Restored project'});await new Promise(res=>tx.oncomplete=res);db.close()}""")
    p.reload()
    expect(p.locator('.diary-project')).to_contain_text('Restored project')
    expect(p.locator('.month-grid')).to_contain_text('Unrelated note XYZ')
    scope(p,'All projects')
    goto(p,url,'/calendar?mode=day&date='+DAY)
    expect(p.locator('.upcoming')).to_contain_text('Other project task')
    print('PASS sidebar diary filter across day/3-day/week/month, stored ID, empty/deleted project, explicit context and reset',flush=True)

    goto(p,url,'/trash')
    expect(p.locator('.trash-list')).to_contain_text('Personal trash fixture')
    expect(p.locator('.trash-list')).not_to_contain_text('AI trash fixture')
    p.get_by_role('button',name='Empty Trash: My space',exact=True).click()
    confirm=p.locator('.confirm-modal')
    expect(confirm).to_contain_text('My space: 1')
    expect(confirm).not_to_contain_text('AI workspace: 1')
    confirm.get_by_role('button',name='Cancel',exact=True).click()
    combo=p.locator('.trash-scope-bar [aria-haspopup=listbox]')
    option(p,combo,'Both spaces')
    p.get_by_role('button',name='Empty Trash: Both spaces',exact=True).click()
    expect(confirm).to_contain_text('My space: 1');expect(confirm).to_contain_text('AI workspace: 1')
    expect(confirm.get_by_role('button',name='Delete 2 permanently',exact=True)).to_be_visible()
    confirm.get_by_role('button',name='Cancel',exact=True).click()
    option(p,combo,'My space');p.get_by_role('button',name='Empty Trash: My space',exact=True).click()
    confirm.get_by_role('button',name='Delete 1 permanently',exact=True).click()
    expect(p.locator('.trash-list')).not_to_contain_text('Personal trash fixture')
    option(p,combo,'AI workspace')
    expect(p.locator('.trash-list')).to_contain_text('AI trash fixture')
    print('PASS per-space and both-space counts, cancel, and real scoped deletion of synthetic data only',flush=True)


def run_mobile(p, url):
    goto(p,url,'/calendar?mode=day&date=2026-12-22')
    scope(p,'ChatGPT Fixture')
    expect(p.locator('.m-day')).to_contain_text('Scoped note ABC')
    expect(p.locator('.m-day')).not_to_contain_text('Unrelated note XYZ')
    assert p.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    goto(p,url,'/calendar?mode=month&date=2026-12-22')
    expect(p.locator('.diary-project')).to_contain_text('ChatGPT Fixture')
    expect(p.locator('.month-grid')).to_contain_text('Scoped note ABC')
    assert p.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    p.set_viewport_size({'width':360,'height':800})
    expect(p.locator('.diary-project')).to_be_visible()
    assert p.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    print('PASS mobile touch calendar sheet, day/month, persisted project; no horizontal overflow at 390px or 360px',flush=True)


if __name__=='__main__':
    root=Path(__file__).resolve().parents[2]/'dist'
    assert (root/'index.html').is_file(), 'Run npm run build first'
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Site,directory=str(root))) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium'))
                base=f'http://127.0.0.1:{server.server_port}'
                for mobile in (False,True):
                    ctx=browser.new_context(locale='en-CA',timezone_id='America/Toronto',is_mobile=mobile,
                        has_touch=mobile,viewport={'width':390 if mobile else 1365,'height':844 if mobile else 900},
                        reduced_motion='reduce', service_workers='block')
                    ctx.route('**/*',lambda r:r.continue_() if urlsplit(r.request.url).netloc==urlsplit(base).netloc else r.abort())
                    ctx.set_default_timeout(6000)
                    page=ctx.new_page(); errors=[]
                    page.on('pageerror',lambda e:errors.append(str(e)))
                    page.clock.set_fixed_time(FIXED); goto(page,base,'/home')
                    expect(page.locator('.sb-new' if not mobile else '.pane-body')).to_be_visible()
                    page.evaluate(SEED);page.reload()
                    (run_mobile if mobile else run_desktop)(page,base)
                    assert not errors,errors
                    ctx.close()
                browser.close()
        finally:
            server.shutdown()
