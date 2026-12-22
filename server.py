import json, threading, os, sys
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
DB={}; VER={}; LOCK=threading.Lock()
class H(SimpleHTTPRequestHandler):
  def __init__(s,*a,**k): super().__init__(*a,directory='/tmp/t27',**k)
  def log_message(s,*a): pass
  def _j(s,o,code=200):
    b=json.dumps(o).encode(); s.send_response(code); s.send_header('Content-Type','application/json'); s.send_header('Content-Length',str(len(b))); s.end_headers(); s.wfile.write(b)
  def do_GET(s):
    if s.path.startswith('/db/'):
      p=s.path[4:]
      with LOCK: return s._j({'exists':p in DB,'data':DB.get(p),'v':VER.get(p,0)})
    return super().do_GET()
  def do_POST(s):
    n=int(s.headers.get('Content-Length',0)); body=json.loads(s.rfile.read(n) or b'{}')
    p=s.path[4:]
    with LOCK:
      if 'expect' in body and body['expect']!=VER.get(p,0): return s._j({'ok':False,'conflict':True})
      op=body['op']
      if op=='set': DB[p]=body['data']
      elif op=='update':
        if p not in DB: return s._j({'ok':False,'missing':True})
        for k,v in body['data'].items():
          if isinstance(v,dict) and v.get('__del'): DB[p].pop(k,None)
          else: DB[p][k]=v
      elif op=='delete': DB.pop(p,None)
      VER[p]=VER.get(p,0)+1
      return s._j({'ok':True,'v':VER[p]})
ThreadingHTTPServer(('127.0.0.1',8827),H).serve_forever()
