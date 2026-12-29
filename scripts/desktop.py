"""Read the installed plugin through the local desktop protocol. No model turns or saved chats."""
import subprocess, threading,json,os,sys,pathlib
p=subprocess.Popen(['codex.exe','app-server','--stdio'],stdin=-1,stdout=-1,stderr=subprocess.DEVNULL,encoding='utf8')
timer=threading.Timer(65,p.kill);timer.start()
def send(msg):
 p.stdin.write(json.dumps(msg)+'\n');p.stdin.flush()
i=0
def rpc(name,**kwargs):
 global i
 i+=1
 send({'jsonrpc':'2.0','method':name,'params':kwargs,'id':i})
 while True:
  line=p.stdout.readline()
  if not line:raise RuntimeError("App server closed at "+name)
  r=json.loads(line)
  if r.get('id')!=i:continue
  if 'error' in r:raise RuntimeError(name+': '+str(r['error'])[:500])
  return r['result']
try:
 rpc('initialize',clientInfo=dict(name='myswarm-desktop-test',version='0.1.11'),capabilities=dict(experimentalApi=True))
 send({'jsonrpc':'2.0','method':'initialized'})
 installed=rpc('plugin/installed',cwds=[str(pathlib.Path.cwd())])
 for market in installed['marketplaces']:
  for x in market['plugins']:
   if x['name']=='myswarm':print('Plugin',x['id'],x['enabled'],x['installed'],x['interface']['displayName'],x['interface']['capabilities'],flush=True)
 status=next(x for x in rpc('mcpServerStatus/list')['data'] if x.get('pluginId')=='myswarm@myswarm-local')
 print('Host',status['name'],len(status['tools']),'tools',flush=True)
 tool=status['tools']['myswarm_dashboard']
 assert tool['_meta']['openai/ui']['entrypoints']==[{'type':'global'},{'type':'thread'}]
 print('Dashboard advertised in global and thread views',flush=True)
 uri=tool['_meta']['ui']['resourceUri']
 content=rpc('mcpServer/resource/read',server='myswarm',uri=uri)['contents'][0]
 print('Global',content['uri'],content['mimeType'],len(content['text']),flush=True)
 assert content['mimeType']=='text/html;profile=mcp-app'
 assert content['text']==(pathlib.Path(__file__).resolve().parents[1]/'plugins/myswarm/server/dashboard.html').read_bytes().decode('utf8')
 for legacy in ('control-v3.html','control-v4.html'):
  assert rpc('mcpServer/resource/read',server='myswarm',uri='ui://myswarm/'+legacy)['contents'][0]['text']==content['text']
 print('Both earlier dashboard addresses still resolve',flush=True)
 t=rpc('thread/start',cwd=str(pathlib.Path.cwd()),ephemeral=True,sandbox='read-only',approvalPolicy='never')['thread']['id']
 arg=dict(threadId=t,server='myswarm')
 c=rpc('mcpServer/resource/read',**arg,uri=uri)['contents'][0]
 assert c['text']==content['text']
 print('Thread',c['uri'],len(c['text']),flush=True)
 result=rpc('mcpServer/tool/call',**arg,tool='myswarm_dashboard',arguments={})
 assert not result.get('isError') and 'swarms' in result['structuredContent']
 print('Snapshot',result.keys(),result.get('isError'),len(result.get('structuredContent',{}).get('swarms',[])),flush=True)
finally:
 p.stdin.close();p.wait(timeout=12);timer.cancel()
