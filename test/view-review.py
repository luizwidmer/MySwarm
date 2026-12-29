"""Run after central builds: python -B test/view-review.py.

Exercises the packaged view in an in-memory MCP host. No server, state or workers.
"""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

html = Path('plugins/myswarm/server/dashboard.html').read_text(encoding='utf-8')
models = [
    dict(id='deep', label='Deep', description='Most capable', efforts=['medium', 'high'], isDefault=True),
    dict(id='swift', label='Swift', description='Fast', efforts=['low', 'high', 'ultra'], isDefault=False),
]
tiers = ['routine', 'standard', 'complex', 'critical']
settings = dict(slots=2, maxWorkers=12, maxPlans=24, timeoutMinutes=20, plannerModel=None,
                plannerEffort=None, priority=5, tokenBudget=0, adaptivePlanner=True, steerMode='adaptive',
                routing={'standard': {'model': 'deep', 'effort': 'high'}})
swarm = dict(id='fixture', title='Revisão São Paulo ' + 'x' * 90, workspace='C:/project/' + 'x' * 100,
             access='read-only', status='attention', settings=settings, goal='Goal', summary='Question?',
             orders=[], log=[], runs=[dict(key='P1', kind='planner', role='Planner', task='Plan', owns=[],
             started=1, ended=2, status='done', askedAfter=0, result='Question?',
             timingAdvice=[dict(rule='direct', guidance='Check the <brief> first.')],
             plannerDecision=dict(action='ask', assignments=0))],
             catalog=models, requiredFiles=['relatório.md'], supervisorWarning='Supervisor disconnected',
             usageSummary=dict(known=100, measured=1, missing=1, active=0, cached=10, planner=100, worker=0))
swarm['runs'].append(dict(key='W1', kind='worker', role='Copy', task='Check', owns=[],
                          started=2, ended=3, status='done', result='Final text', checks=['Checked accents'],
                          caveats=['Preview <skipped>'], verbatimInput='texto.txt', model='Local transcript'))
swarm['runs'].append(dict(key='W2', kind='worker', role='Check file', task='Inspect', owns=[],
                          started=3, ended=4, status='done', result='Missing',
                          inputStatus=[dict(name='lista.csv', state='missing')]))
rows = [dict(id='fixture', title=swarm['title'], status='attention', slots=2, active=0, workers=0),
        dict(id='archived', title='Archived swarm', status='complete', slots=2, active=0, workers=0, archived=True)]
manager = dict(models=models, defaults=[dict(tier=t, model='deep', effort='high') for t in tiers], routing=settings['routing'])
calls = []
def tool(params):
    name, args = params['name'], params.get('arguments', {})
    calls.append((name, args))
    if name == 'myswarm_status': result = dict(current=swarm, swarms=rows)
    elif name == 'myswarm_manager': result = manager
    else: result = {}
    return dict(structuredContent=result, content=[])

with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True)
    page = browser.new_page(viewport=dict(width=1280, height=900))
    page.route('**/*', lambda route: route.abort())
    page.expose_function('toolCall', tool)
    page.set_content('''<iframe style="border:0;width:100%;height:100vh"></iframe><script>
      window.addEventListener('message', async e => {
        const {id,method,params}=e.data; if(id==null||!method)return;
        let result={};
        if(method==='ui/initialize')result={protocolVersion:params.protocolVersion,
          hostInfo:{name:'Fixture',version:'1'},hostCapabilities:{serverTools:{},serverResources:{}},
          hostContext:{theme:'light',displayMode:'fullscreen',availableDisplayModes:['fullscreen','inline']}};
        if(method==='tools/call')result=await window.toolCall(params);
        e.source.postMessage({jsonrpc:'2.0',id,result},'*');
      });</script>''')
    page.eval_on_selector('iframe', '(f,html)=>f.srcdoc=html', html)
    f = page.frame_locator('iframe')
    f.locator('main h1').wait_for()
    assert 'relatório.md' in f.locator('main').inner_text()
    assert 'Supervisor disconnected' in f.locator('main').inner_text()
    assert 'lower bound' in f.locator('main').inner_text()
    assert f.locator('[data-act="answer"]').count() == 1
    assert f.locator('#list [data-id="archived"]').count() == 0
    f.locator('#show-archived').check()
    assert f.locator('#list [data-id="archived"]').count() == 1
    f.locator('#search').fill('revisão')
    assert f.locator('#list button').count() == 1
    f.locator('[data-act="manager"]').click()
    f.locator('#model-standard').select_option('swift')
    assert f.locator('#eff-standard').input_value() == 'high'
    f.locator('#model-standard').select_option('deep')
    f.locator('#eff-standard').select_option('medium')
    f.locator('#submit').click()
    f.locator('dialog').wait_for(state='hidden')
    payload = [args for name, args in calls if name == 'myswarm_command'][-1]
    assert payload['settings']['routing'] == {'standard': {'effort': 'medium'}}, payload
    assert payload['expectedSettings']['routing'] == {'standard': {'effort': 'high'}}, payload
    f.locator('[data-act="manager"]').click()
    f.locator('#model-routine').select_option('')
    assert 'ultra' in f.locator('#eff-routine').locator('option').all_text_contents()
    assert 'Resolved:' in f.locator('#preview-routine').inner_text()
    before = len(calls)
    f.locator('dialog summary').click()
    f.locator('#try-reasoning').select_option('coupled')
    f.locator('#try-verification').select_option('limited')
    assert 'raised to complex' in f.locator('#preview-routine').inner_text()
    assert 'deep / high' in f.locator('#preview-complex').inner_text()
    f.locator('#try-reasoning').select_option('direct')
    f.locator('#try-verification').select_option('objective')
    assert 'swift / low' in f.locator('#preview-routine').inner_text()
    assert not any(name == 'myswarm_command' for name, _ in calls[before:])
    f.locator('[data-act="close"]').click()
    manager['models'] = [
        dict(id=mid, label=mid, description=desc, efforts=['low','medium','high'], isDefault=False)
        for mid, desc in [('gpt-6-luna','Affordable simple work'),('gpt-6.2-sol','Balanced everyday work'),
                          ('gpt-6.3-astra','Most capable')]]
    f.locator('[data-act="manager"]').click()
    f.locator('dialog summary').click()
    f.locator('#try-reasoning').select_option('direct')
    f.locator('#try-verification').select_option('objective')
    assert 'gpt-6.2-sol / low · calibrated' in f.locator('#preview-routine').inner_text()
    f.locator('#model-routine').select_option('gpt-6-luna')
    assert 'calibrated' not in f.locator('#preview-routine').inner_text()
    f.locator('#try-reasoning').select_option('coupled')
    assert 'gpt-6.3-astra / medium · calibrated' in f.locator('#preview-complex').inner_text()
    f.locator('[data-act="close"]').click()
    manager['models'] = models
    f.locator('[data-act="summary"]').click()
    assert 'W1 · Checked accents' in f.locator('dialog').inner_text()
    assert 'W1 · Preview <skipped>' in f.locator('dialog').inner_text()
    f.locator('[data-act="close"]').click()
    f.locator('[data-act="reports"]').click()
    f.locator('[data-run="P1"]').first.click()
    assert 'ask · 0 new assignments' in f.locator('dialog').inner_text()
    assert 'Check the <brief> first.' in f.locator('dialog').inner_text()
    f.locator('[data-act="close"]').click()
    f.locator('[data-act="reports"]').click()
    f.locator('[data-run="W1"]').first.click()
    assert 'No worker model call' in f.locator('dialog').inner_text()
    assert 'Preview <skipped>' in f.locator('dialog').inner_text()
    f.locator('[data-act="close"]').click()
    f.locator('[data-act="reports"]').click()
    f.locator('[data-run="W2"]').first.click()
    assert 'lista.csv · missing' in f.locator('dialog').inner_text()
    f.locator('[data-act="close"]').click()
    f.locator('header [data-act="new"]').first.click()
    f.locator('dialog summary').click()
    assert f.locator('[name="verbatimInputs"]').is_visible()
    f.locator('[data-act="close"]').click()
    for width in (768, 375, 320):
        page.set_viewport_size(dict(width=width, height=800))
        assert f.locator('body').evaluate('(b)=>b.scrollWidth<=window.innerWidth'), width
    browser.close()
print('PASS: dashboard routing, evidence, filters and responsive layout')
