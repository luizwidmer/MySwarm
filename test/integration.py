"""Run against a source or installed MySwarm plugin, with disposable data and a synthetic CLI."""
import json, os, subprocess, sys, time, tempfile, threading
from pathlib import Path
import yaml
ROOT=Path(__file__).resolve().parents[1]
PLUGIN=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT/'plugins/myswarm'
OUT=ROOT/'.tmp'
OUT.mkdir(exist_ok=True)
manifest=json.loads((PLUGIN/'plugin.json').read_text(encoding='utf8'))
legacy=json.loads((PLUGIN/'.codex-plugin/plugin.json').read_text(encoding='utf8'))
mcp=json.loads((PLUGIN/'mcp.json').read_text(encoding='utf8'))
ui=manifest['extensions']['com.openai']['interface']
assert ui==legacy['interface'] and len(ui['shortDescription'])<=30
for key in ['logo','logoDark','composerIcon','composerIconDark']:
    assert (PLUGIN/ui[key]).is_file()
for name in ['planner','worker']:
    assert json.loads((PLUGIN/'server'/(name+'.json')).read_text())['additionalProperties'] is False
skill=(PLUGIN/'skills/myswarm/SKILL.md').read_text(encoding='utf8')
assert yaml.safe_load(skill.split('---')[1])['name']=='myswarm'
assert mcp['mcpServers']['myswarm']['command']=='node'
def fixture(folder):
    binary=folder/'FakeCodex.exe'
    compiler=Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    subprocess.run([str(compiler),'/nologo','/r:System.Web.Extensions.dll','/out:'+str(binary),str(ROOT/'test/FakeCodex.cs')],check=True)
    assert binary.is_file()
    return binary
class Client:
    def __init__(self,folder,binary):
        self.seq=0
        self.lock=threading.Lock()
        env={**os.environ,'MYSWARM_DB':str(folder/'test.sqlite'),'MYSWARM_CODEX':str(binary),'CODEX_HOME':str(folder)}
        cmd=mcp['mcpServers']['myswarm']
        self.p=subprocess.Popen([cmd['command']]+[x.replace('${PLUGIN_ROOT}',str(PLUGIN)) for x in cmd['args']],
            cwd=PLUGIN,stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf8',env=env)
        self.rpc('initialize',dict(protocolVersion='2025-06-18',capabilities={},clientInfo={'name':'Fixture','version':'1.0'}))
        self.send(dict(jsonrpc='2.0',method='notifications/initialized'))
    def send(self,msg):
        self.p.stdin.write(json.dumps(msg)+'\n')
        self.p.stdin.flush()
    def rpc(self,method,params):
        with self.lock:
            self.seq+=1
            self.send(dict(id=self.seq,jsonrpc='2.0',method=method,params=params))
            while True:
                line=self.p.stdout.readline()
                assert line,'Server closed'
                d=json.loads(line)
                if d.get('id')==self.seq:break
            assert 'error' not in d,d
            return d['result']
    def tool(self,name,**kwargs):
        result=self.rpc('tools/call',{'name':'myswarm_'+name,'arguments':kwargs})
        assert not result.get('isError'),result.get('content')
        return result['structuredContent']
    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=6)
    def wait(self,key,condition,seconds=12):
        end=time.monotonic()+seconds
        while time.monotonic()<end:
            s=self.tool('status',id=key)['current']
            if condition(s):return s
            time.sleep(.15)
        raise RuntimeError(str(s)[:2000])
def live(s):
    return [r for r in s['runs'] if not r.get('ended')]
def main():
    with tempfile.TemporaryDirectory(prefix='myswarm-') as tmp:
        folder=Path(tmp)
        binary=fixture(folder)
        c=Client(folder,binary)
        try:
            tools=c.rpc('tools/list',{})['tools']
            print('MCP tools',*[x['name'] for x in tools],flush=True)
            assert len(tools)==9
            assert len(c.tool('manager')['models'])==2
            preview=c.tool('manager',preview=dict(role='Specialist',task='Apply one clear rule',owns=[],
                workload=dict(difficulty='complex',reasoning='direct',verification='objective',
                              visual=False,highImpact=False,retryOf='',reason='Known criterion')))
            assert (preview['preview']['model'],preview['preview']['effort'])==('deep','low'),preview
            assert preview['planner']['demand']['phase']=='Read-only dispatch'
            uri=c.rpc('resources/list',{})['resources'][0]['uri']
            html=c.rpc('resources/read',{'uri':uri})['contents'][0]['text']
            assert '<script>' in html and '<style>' in html and '<!--JS-->' not in html
            assert c.tool('dashboard')['swarms']==[]
            assert c.tool('panel')['current'] is None
            brief=dict(title='Launch review',workspace=str(folder),goal='Review the release brief and check the numbers.',slots=2)
            key=c.tool('create',**brief)['id']
            assert not live(c.tool('status',id=key)['current'])
            c.tool('command',id=key,action='start')
            c.wait(key,lambda s:len(live(s))==2)
            c.tool('remember',id=key)
            c.close()
            c=Client(folder,binary)
            assert c.tool('dashboard')['current']['id']==key
            finished=c.wait(key,lambda s:s['status']=='complete')
            assert not live(finished)
            assert len(finished['runs'])==4 and finished['runs'][0]['waitForBatch']
            for r in finished['runs']:
                assert r['tokens']==1153 and r['usage']['cachedInput']==512 and r['usage']['reasoningOutput']==50
            compact=c.tool('status',id=key,compact=True)['current']
            assert compact['tokens']==4612 and compact['turns']==4 and 'runs' not in compact and 'catalog' not in compact
            assert {(r['model'],r['route']['effort']) for r in finished['runs'] if r['kind']=='worker'}=={('swift','low'),('deep','high')}
            assert 'Reviewed the draft' in c.tool('report',id=key,run='W1')['run']['result']
            assert 'central review' in c.tool('report',id=key)['summary']
            print('PASS · persisted after reconnect, 2 workers, planner synthesis',flush=True)
            c.tool('command',id=key,action='start',instruction='New editorial pass')
            revised=c.wait(key,lambda s:s['status'] in ('complete','attention'))
            assert revised['status']=='complete',revised['summary']
            follow=c.tool('report',id=key,run='W3')['run']
            assert follow['result']=='Checked the revision' and follow['route']['workload']['retryOf']==''
            assert follow['route']['tier']=='routine' and len(revised['runs'])==7
            print('PASS · reopened project with a completed retry reference, no extra escalation',flush=True)
            brief.update(title='Quarterly report',goal='Long fixture · Prepare an editorial review and verify the numbers before release.')
            second=c.tool('create',**brief)['id']
            c.tool('command',id=second,action='start')
            c.wait(second,lambda s:len(live(s))==2)
            c.tool('command',id=second,action='steer',instruction='Hold for review')
            c.tool('command',id=second,action='configure',settings={'slots':3,'routing':{}})
            c.wait(second,lambda s:s['status']=='attention')
            c.tool('command',id=second,action='interrupt',worker='W2')
            c.wait(second,lambda s:len(live(s))==1)
            c.tool('stop_all')
            c.wait(second,lambda s:not live(s) and s['status']=='paused')
            assert c.tool('status',id=key)['current']['status']=='complete'
            print('PASS · steering, settings, interruption, global stop with zero live runs',flush=True)
            if '--ui' in sys.argv:
                browser(c,html,folder)
            (folder/'notes.txt').write_text('São Paulo',encoding='utf8')
            proof=c.tool('create',title='Proof',goal='Proof fixture. Read notes.txt.',workspace=str(folder))['id']
            c.tool('command',id=proof,action='start')
            c.wait(proof,lambda s:any(r['kind']=='worker' for r in live(s)))
            c.tool('command',id=proof,action='steer',instruction='Use the update')
            final=c.wait(proof,lambda s:s['status']=='complete')
            assert len(final['runs'])==3 and final['summary']=='Verified updated brief'
            assert 'São Paulo' not in json.dumps(final,ensure_ascii=False)
            assert c.tool('status',restore=True)['current']['id']!=proof
            assert c.tool('panel')['current']['id']==c.tool('dashboard')['current']['id']
            assert c.tool('dashboard',id=proof)['current']['id']==proof
            assert c.tool('status',id=proof)['current']['id']==proof
            print('PASS · UTF-8 worker input, no input copy in history, one final plan after steering',flush=True)
            timing=c.tool('create',title='Dispatch',goal='Routing fixture',workspace=str(folder),slots=9)['id']
            c.tool('command',id=timing,action='start')
            recorded=c.wait(timing,lambda s:s['status'] in ('complete','attention'),seconds=30)
            assert recorded['status']=='complete',recorded['summary']
            trace=c.tool('report',id=timing)['runs']
            assert [r['key'] for r in trace]==['P1','W1','P2','W2','P3','W3','P4']
            assert [r['plannerEffort'] for r in trace[::2]]==['medium','medium','high','medium']
            assert [r['route']['effort'] for r in trace[1::2]]==['low','low','medium']
            assert [r.get('blocker') for r in trace[1::2]]==['input','verification',None]
            print('PASS · resource retry, verification escalation, recovery and no speculative planner',flush=True)
        finally:
            if c.p.poll() is None:
                c.tool('stop_all')
                for row in c.tool('status')['swarms']:
                    c.wait(row['id'],lambda s:not live(s))
                c.close()
def browser(c,html,folder):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True)
        page=b.new_page(viewport={'width':1440,'height':960})
        page.set_default_timeout(8500)
        errors=[]
        page.on("pageerror",lambda ex: errors.append(str(ex)))
        page.on("console",lambda msg:print("browser",msg.text[:300]) if msg.type=='error' else None)
        page.route("**/*", lambda route: route.abort())
        page.expose_function('toolCall',lambda params:c.rpc('tools/call',params))
        page.set_content("""<body style='margin:0'><iframe style="border:0;width:100%;height:100vh"></iframe><script>
          window.held = [];
          window.holdStatus = false;
          window.addEventListener('message',async e=>{
            const {id,method,params}=e.data;
            if(id==null||!method)return;
            let result={};
            if(method==='ui/initialize')result={protocolVersion:params.protocolVersion,
                hostInfo:{name:'Desktop fixture',version:'26.1218.6710'},hostCapabilities:{serverTools:{},serverResources:{}},
                hostContext:{theme:'light',displayMode:'fullscreen',availableDisplayModes:['fullscreen','inline']}};
            if(method==='tools/call'){
              result=await window.toolCall(params);
              if(holdStatus && params.name==='myswarm_status'){
                const fail=await new Promise(resolve=>held.push({swarm:params.arguments.id,resolve}));
                if(fail)result={isError:true,content:[{type:'text',text:'Status unavailable'}]};
              }
            }
            e.source.postMessage({jsonrpc:'2.0',id,result},'*');
          });
          </script></body>""")
        page.eval_on_selector("iframe","(f,html)=>f.srcdoc=html",html)
        f=page.frame_locator('iframe')
        def click(action):
            f.locator(f'[data-act="{action}"]').first.click()
        def fill(name,text):
            f.locator(f'[name="{name}"]').fill(text)
        def submit():
            f.locator('#submit').click()
            f.locator('dialog').wait_for(state='hidden')
        try:
            f.locator('main h1').wait_for()
            click('new')
            fill('title','Release checklist')
            fill('goal','Check the editorial brief and verify the figures for the quarterly release.')
            fill('workspace',str(folder))
            submit()
            f.locator('main h1',has_text='Release checklist').wait_for()
            switcher=f.locator('#switcher')
            release=switcher.input_value()
            # Keep the dashboard stale while another client changes the routing rules.
            page.evaluate('window.holdStatus=true')
            initial={'standard':dict(model='deep',effort='high'),'critical':dict(model='swift',effort='low')}
            c.tool('command',id=release,action='configure',settings={'routing':initial})
            click('manager')
            assert f.locator('#model-standard').input_value()=='deep'
            assert f.locator('#eff-standard').input_value()=='high'
            f.locator('#model-standard').select_option('swift')
            f.locator('#eff-standard').select_option('medium')
            page.screenshot(path=OUT/'routing.png')
            newer=dict(model='deep',effort='xhigh')
            c.tool('command',id=release,action='configure',settings={'routing':{**initial,'critical':newer}})
            page.evaluate('() => { holdStatus=false; held.splice(0).forEach(r=>r.resolve()); }')
            submit()
            rules=c.tool('manager',id=release)['routing']
            assert rules=={'standard':dict(model='swift',effort='medium'),'critical':newer},rules
            click('settings')
            c.tool('command',id=release,action='configure',settings={'timeoutMinutes':12})
            fill('maxWorkers','16')
            submit()
            saved=c.tool('status',id=release)['current']['settings']
            assert saved['timeoutMinutes']==12 and saved['maxWorkers']==16,saved
            click('start')
            submit()
            f.locator('.worker').nth(1).wait_for()
            f.locator('.planner .waiting').wait_for()
            assert 'Running' in f.locator('.heading').inner_text()
            assert 'Duplicate assignment' not in f.locator('body').inner_text()
            assert 'swift · low' in f.locator('.worker').first.inner_text()
            assert 'deep · high' in f.locator('.worker').nth(1).inner_text()
            assert f.locator('.slot').count()==1
            for width,height in [(1440,960),(768,1024),(375,812)]:
                page.set_viewport_size({'width':width,'height':height})
                page.wait_for_timeout(100)
                assert f.locator('body').evaluate('(b)=>b.scrollWidth<=window.innerWidth'),width
                page.screenshot(path=OUT/f'panel-{width}.png')
            page.set_viewport_size({'width':1440,'height':960})
            page.evaluate("""document.querySelector('iframe').contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:{theme:'dark'}},'*')""")
            page.wait_for_timeout(100)
            assert f.locator('html').evaluate('(h)=>getComputedStyle(h).colorScheme')=='dark'
            page.screenshot(path=OUT/'dark.png')
            f.locator('.worker').first.click()
            assert 'effort' in f.locator('dialog').inner_text()
            click('close')
            click('steer')
            fill('instruction','Hold for review')
            submit()
            f.locator('.planner .attention').wait_for()
            assert 'Which version' in f.locator('.planner').inner_text()
            click('all')
            submit()
            f.locator('.worker').first.wait_for(state='detached')
            click('reports')
            assert f.locator('.feed button').count()>=3
            # A keyboard user must be able to inspect the same row or run after a poll.
            row=f.locator(f'#list [data-id="{release}"]')
            card=f.locator('.feed [data-run]').first
            for item in [row,card]:
                item.focus()
                page.wait_for_timeout(2750)
                assert item.evaluate('(b)=>b===b.ownerDocument.activeElement')
            page.keyboard.press('Enter')
            f.locator('dialog').wait_for()
            click('close')
            # Hold an old poll and a user selection across the next polling interval.
            ids={row['title']:row['id'] for row in c.tool('status')['swarms']}
            launch,quarter=ids['Launch review'],ids['Quarterly report']
            def wait_status(key):
                page.wait_for_function('key=>held.some(r=>r.swarm===key)',arg=key)
            def reply(key,fail=False):
                page.evaluate('([key,fail])=>held.splice(held.findIndex(r=>r.swarm===key),1)[0].resolve(fail)',[key,fail])
            page.evaluate('window.holdStatus=true')
            wait_status(release)
            f.locator(f'#list [data-id="{launch}"]').click()
            wait_status(launch)
            f.locator('[data-act="settings"]').evaluate('(button)=>button.click()')
            assert not f.locator('dialog').is_visible()
            page.wait_for_timeout(2700)
            assert page.evaluate('held.map(r=>r.swarm)')==[release,launch]
            reply(launch)
            f.locator('main h1',has_text='Launch review').wait_for()
            reply(release)
            # The newest mobile selection wins, even if an older request fails late.
            page.set_viewport_size({'width':375,'height':812})
            switcher.select_option(release)
            wait_status(release)
            switcher.select_option(quarter)
            wait_status(quarter)
            reply(quarter)
            f.locator('main h1',has_text='Quarterly report').wait_for()
            reply(release,True)
            assert not f.locator('#error').is_visible()
            switcher.select_option(release)
            wait_status(release)
            reply(release,True)
            f.locator('#error',has_text='Status unavailable').wait_for()
            assert switcher.input_value()==quarter
            click('settings')
            assert f.locator('dialog').is_visible()
            click('close')
            page.evaluate('() => { holdStatus=false; held.splice(0).forEach(r=>r.resolve()); }')
            switcher.select_option(release)
            f.locator('main h1',has_text='Release checklist').wait_for()
            assert not f.locator('#error').is_visible()
            assert not errors,errors
            page.wait_for_timeout(300)
            assert c.tool('dashboard')['current']['id']==release
            page.eval_on_selector("iframe","(f,html)=>f.srcdoc=html",html)
            f.locator('main h1',has_text='Release checklist').wait_for()
            print('PASS - MCP App controls, model routing, 3 widths and dark mode',flush=True)
        except Exception:
            print('UI errors',errors,f.locator('body').inner_text()[:1300],flush=True)
            page.screenshot(path=OUT/'error.png')
            raise
        finally:
            b.close()

if __name__=='__main__':
    main()
