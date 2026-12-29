"""Check the installed package and live model catalog without launching paid turns."""
import json, os, subprocess, sys, threading
from pathlib import Path
root=Path(__file__).resolve().parents[1]
plugin=Path(sys.argv[1]).resolve()
source=root/'plugins/myswarm'
for path in source.rglob('*'):
    if path.is_file():
        relative=path.relative_to(source)
        assert path.read_bytes()==(plugin/relative).read_bytes(),relative
print('Installed files match the source package.')
metadata=json.loads((plugin/'mcp.json').read_text())['mcpServers']['myswarm']
args=[metadata['command']]+[a.replace('${PLUGIN_ROOT}',str(plugin)) for a in metadata['args']]
p=subprocess.Popen(args,cwd=plugin,stdin=-1,stdout=-1,encoding='utf-8')
timeout=threading.Timer(30,p.kill)
timeout.start()
def send(d):
    p.stdin.write(json.dumps(d)+'\n')
    p.stdin.flush()
def rpc(i,method,params):
    send(dict(jsonrpc='2.0',method=method,id=i,params=params))
    while True:
        line=p.stdout.readline()
        if not line:raise RuntimeError('MCP server exited or timed out')
        msg=json.loads(line)
        if msg.get('id')==i:
            assert 'error' not in msg,msg.get('error')
            assert not msg['result'].get('isError'),msg['result'].get('content')
            return msg['result']
try:
    rpc(1,'initialize',dict(protocolVersion='2025-06-18',capabilities={},clientInfo={'name':'myswarm-test','version':'0.1.10'}))
    send(dict(jsonrpc='2.0',method='notifications/initialized'))
    tools=rpc(2,'tools/list',{})['tools']
    assert len(tools)==9
    print('Tools',*[item['name'] for item in tools])
    entries={x['name']:[e['type'] for e in x['_meta']['openai/ui']['entrypoints']] for x in tools if x.get('_meta',{}).get('openai/ui')}
    assert entries=={'myswarm_dashboard':['global','thread']},entries
    resource=rpc(3,'resources/list',{})['resources'][0]
    view=rpc(4,'resources/read',{'uri':resource['uri']})['contents'][0]['text']
    assert 'MySwarm' in view and len(view)>10000
    info=rpc(5,'tools/call',{'name':'myswarm_status','arguments':{}})['structuredContent']
    print('Swarms',len(info['swarms']),'Active turns',sum(s['active'] for s in info['swarms']))
    compact=rpc(7,'tools/call',{'name':'myswarm_status','arguments':{'compact':True}})['structuredContent']
    if info['current'] and compact['current']:
        assert 'runs' not in compact['current'] and 'catalog' not in compact['current']
        print('Status bytes, full and compact',len(json.dumps(info)),len(json.dumps(compact)))
    catalog=rpc(6,'tools/call',{'name':'myswarm_manager','arguments':{}})['structuredContent']
    print('Models',len(catalog['models']))
    for item in catalog['defaults']:
        assert any(m['id']==item['model'] and item['effort'] in m['efforts'] for m in catalog['models'])
        print(item['tier'],item['model'],item['effort'])
finally:
    p.stdin.close()
    p.wait(timeout=5)
    timeout.cancel()
if '--host' in sys.argv:
    # Use a disposable Codex profile with only this plugin for host discovery.
    p=subprocess.Popen(['codex.exe','app-server','--stdio'],stdin=-1,stdout=-1,stderr=subprocess.DEVNULL,encoding='utf8')
    timeout=threading.Timer(30,p.kill)
    timeout.start()
    try:
        rpc(1,'initialize',dict(clientInfo=dict(name='myswarm-verify',version='0.1.10'),capabilities=dict(experimentalApi=True)))
        send(dict(jsonrpc='2.0',method='initialized'))
        statuses=rpc(2,'mcpServerStatus/list',{})['data']
        status=next(x for x in statuses if x.get('pluginId')=='myswarm@myswarm-local')
        tools=status['tools']
        assert len(tools)==9,len(tools)
        skills=rpc(3,'skills/list',{})['data']
        names=[s['name'] for result in skills for s in result['skills'] if 'myswarm' in s['name']]
        assert names
        print('Codex host registered',status['name'],len(tools),'tools and skill',names)
    finally:
        p.stdin.close()
        p.wait(timeout=5)
        timeout.cancel()
