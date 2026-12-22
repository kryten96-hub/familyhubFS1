# Two phones editing the family data at the same moment, against a fake Firebase.
# Run with: python3 tests/two-phones.test.py   (needs: pip install playwright && playwright install chromium)
import json, time, subprocess, urllib.request, sys, os, shutil
from playwright.sync_api import sync_playwright
HERE=os.path.dirname(os.path.abspath(__file__)); os.makedirs('/tmp/t27',exist_ok=True); shutil.copy(os.path.join(HERE,'..','index.html'),'/tmp/t27/index.html')
srv=subprocess.Popen(['python3',os.path.join(HERE,'server.py')]); time.sleep(0.8)
S={'people':[{'id':'p1','n':'Stephen','c':'#7b2ff7'},{'id':'p2','n':'Amy','c':'#e0457b'},{'id':'p3','n':'Otis','c':'#2e9c4b'}],'chores':[],'events':[],'info':[],'bins':[],'notes':[]}
S['shop']=[{'id':'m1','t':'Milk','c':'🥛 Dairy & eggs','d':0,'l':'Main','q':1},{'id':'e1','t':'Eggs','c':'🥛 Dairy & eggs','d':0,'l':'Main','q':1}]
def post(p,o): urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8827/db/'+p,data=json.dumps(o).encode(),method='POST')).read()
def get(p): return json.loads(urllib.request.urlopen('http://127.0.0.1:8827/db/'+p).read())
post('users/u1',{'op':'set','data':{'fid':'F'}}); post('users/u2',{'op':'set','data':{'fid':'F'}})
post('families/F',{'op':'set','data':{'name':'Test','code':'ABC123','owner':'u1'}})
post('families/F/data/state',{'op':'set','data':S})
H=os.path.dirname(os.path.abspath(__file__))
FK={'firebase-app.js':H+'/fake-firebase-app.js','firebase-auth.js':H+'/fake-firebase-auth.js','firebase-firestore.js':H+'/fake-firestore.js'}
errs=[]
with sync_playwright() as p:
  b=p.chromium.launch()
  def phone(uid):
    c=b.new_context(viewport={'width':412,'height':900})
    def r(route):
      n=route.request.url.split('/')[-1]
      if n in FK: route.fulfill(path=FK[n],content_type='application/javascript',headers={'Access-Control-Allow-Origin':'*'})
      else: route.abort()
    c.route('https://www.gstatic.com/**',r); c.route('https://fonts.googleapis.com/**',lambda r: r.abort()); c.route('https://**.themealdb.com/**',lambda r: r.abort()); c.route('https://images.pexels.com/**',lambda r: r.abort())
    c.add_init_script(f"window.__uid='{uid}';localStorage.setItem('fam-me','p1')")
    g=c.new_page(); g.on('pageerror',lambda e: errs.append(str(e))); g.on('console',lambda m: (m.type=='error' and 'ERR_FAILED' not in m.text and errs.append(m.text[:120]))); g.goto('http://127.0.0.1:8827/index.html'); g.wait_for_timeout(1800); return g
  A=phone('u1'); B=phone('u2')
  names=lambda g: g.evaluate("JSON.parse(localStorage.getItem('fam')).shop.map(x=>x.t+(x.d?'✓':'')).sort().join(',')")
  db=lambda: ','.join(sorted(x['t']+('✓' if x.get('d') else '') for x in get('families/F/data/state')['data']['shop']))
  print('start A',names(A),'| B',names(B),'| login shown',A.evaluate("!!document.getElementById('login')"))
  # 1. both add at the same moment
  for g,n in ((A,'Bread'),(B,'Tea')):
    g.evaluate("go('shop')"); g.wait_for_timeout(200)
  A.fill('#shIn','Bread'); B.fill('#shIn','Tea')
  A.evaluate("setTimeout(()=>document.getElementById('shIn').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})),0)")
  B.evaluate("setTimeout(()=>document.getElementById('shIn').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})),0)")
  A.wait_for_timeout(2500)
  print('1 both add   | DB',db(),'| A',names(A),'| B',names(B))
  # 2. A ticks Milk while B deletes Eggs
  A.evaluate("setTimeout(()=>shTick('m1'),0)")
  B.evaluate("setTimeout(()=>{shOpen('e1');setTimeout(()=>shDel(),300)},0)")
  A.wait_for_timeout(3000)
  print('2 tick+delete| DB',db(),'| A',names(A),'| B',names(B))
  # 3. A adds a chore while B adds a shopping item
  A.evaluate("go('chores')"); A.wait_for_timeout(300)
  A.evaluate("chOpen()"); A.wait_for_timeout(500); A.fill('#shTitle','Paint fence')
  A.evaluate("setTimeout(()=>chSave(),0)")
  B.fill('#shIn','Jam'); B.evaluate("setTimeout(()=>document.getElementById('shIn').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})),0)")
  A.wait_for_timeout(3000)
  st=get('families/F/data/state')['data']
  print('3 chore+shop | DB has fence',any(c['t']=='Paint fence' for c in st['chores']),'| shop',db(),'| B has fence',B.evaluate("JSON.parse(localStorage.getItem('fam')).chores.some(c=>c.t==='Paint fence')"),'| A shop',names(A))
  # 4. stress: each phone adds 5 items, interleaved quickly
  A.evaluate("go('shop')"); A.wait_for_timeout(200)
  for i in range(5):
    for g,n in ((A,'A%d'%i),(B,'B%d'%i)):
      g.fill('#shIn',n); g.evaluate("setTimeout(()=>document.getElementById('shIn').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})),0)"); g.wait_for_timeout(60)
  A.wait_for_timeout(4000)
  want=set(['A%d'%i for i in range(5)]+['B%d'%i for i in range(5)])
  got=set(db().split(','))
  print('4 stress     | missing',sorted(want-got),'| all 10 in DB',want<=got,'| A has all',want<=set(names(A).split(',')),'| B has all',want<=set(names(B).split(',')))
  print('errors',[e for e in errs if 'ERR_FAILED' not in e][:5])
  b.close()
srv.terminate()
