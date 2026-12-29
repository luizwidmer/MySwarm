"""Reopen the actual local dashboard against disposable SQLite data."""
import os,socket,subprocess,sys,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
plugin=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[1]/'plugins/myswarm'
with tempfile.TemporaryDirectory(prefix='myswarm-local-') as tmp,sync_playwright() as pw:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=str(sock.getsockname()[1])
    env=dict(os.environ,MYSWARM_DB=str(Path(tmp)/'history.sqlite'),MYSWARM_PORT=port)
    def start():
        proc=subprocess.Popen(['node',str(plugin/'server/dashboard.mjs')],env=env,stdout=-1,text=True)
        link=proc.stdout.readline().strip()
        assert link.startswith('http://127.0.0.1:'+port+'/#')
        return proc,link
    proc,link=start()
    root=link.split('#')[0]
    try:
        browser=pw.chromium.launch(headless=True)
        page=browser.new_page(viewport={'width':1280,'height':800})
        page.set_default_timeout(6000)
        errors=[]
        page.on('pageerror',lambda error: errors.append(str(error)))
        page.goto(link)
        page.wait_for_function("localStorage.getItem('myswarm.session') && !location.hash")
        page.locator('main .empty button').or_(page.locator('main .empty')).first.wait_for()
        for title in ('Alpha','Beta'):
            page.locator('header [data-act=new]').click()
            for name,value in [('title',title),('workspace',tmp),('goal','Draft for dashboard persistence checks')]:
                page.locator('form [name='+name+']').fill(value)
            page.locator('#submit').click()
            page.locator('main h1',has_text=title).wait_for()
        page.locator('#list button',has_text='Alpha').click()
        page.locator('main h1',has_text='Alpha').wait_for()
        other,link2=start()
        assert other.wait(timeout=6)==0 and link2!=link
        proc.terminate()
        proc.wait(timeout=6)
        proc,_=start()
        page.reload()
        page.locator('main h1',has_text='Alpha').wait_for()
        assert page.locator('#list button').count()==2 and not errors,errors
        page.set_viewport_size({'width':360,'height':760})
        assert page.locator('#switcher').is_visible()
        assert page.evaluate("document.body.scrollWidth <= window.innerWidth")
        page.locator('#switcher').select_option(index=0)
        page.locator('main h1',has_text='Beta').wait_for()
        browser.close()
        print('PASS · desktop and mobile, saved selection, relaunch and full dashboard restart with two SQLite drafts')
    finally:
        if proc.poll() is None:proc.terminate()
        proc.wait(timeout=5)
