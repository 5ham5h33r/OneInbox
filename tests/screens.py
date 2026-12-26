"""Clicks through OneInbox's screens in a browser, using the mock account.

Needs Go, Python and Chrome:
    pip install playwright
    python tests/screens.py

It builds the engine for this computer and runs it with a throwaway folder, so nothing in the app
or on your phone is touched. To use an engine you have already built, set ONEINBOX_ENGINE to it.
"""
import base64, json, os, socket, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
TMP = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
TOK = "testtesttesttesttesttesttesttesttest"

def start():
    exe = os.environ.get("ONEINBOX_ENGINE")
    if not exe:
        exe = str(Path(TMP.name) / ("engine.exe" if os.name == "nt" else "engine"))
        subprocess.run(["go", "build", "-o", exe, "."], cwd=HERE.parent / "engine", check=True)
    run = subprocess.Popen([exe], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    run.stdin.write(json.dumps({"dir": str(Path(TMP.name) / "data"), "key": base64.b64encode(bytes(32)).decode(), "token": TOK, "dns": [], "port": 0}) + "\n")
    run.stdin.flush()
    return run, int(run.stdout.readline().split()[1])

RUN, PORT = start()
BASE = f"http://127.0.0.1:{PORT}"
URL = f"{BASE}/#token={TOK}"

def api(m,p,b=None):
    r=urllib.request.Request(BASE + p,method=m,headers={"X-OneInbox-Token":TOK,"Content-Type":"application/json"},data=json.dumps(b).encode() if b is not None else None)
    d=urllib.request.urlopen(r).read(); return json.loads(d) if d else None
def fresh():
    api("POST","/api/signout"); api("PUT","/api/settings",{"hidePromos":True,"mutePromos":True,"theme":"system","textSize":100,"muted":{},"categories":[],"looks":{},"swipeRight":"read","swipeLeft":"mute"})
def ctx(p,w=384,h=832,dark=False,scale=2,touch=True,**k):
    global br
    br=p.chromium.launch(channel="chrome", args=["--no-sandbox"] if os.name != "nt" else [])
    c=br.new_context(viewport={"width":w,"height":h},device_scale_factor=scale,has_touch=touch,is_mobile=touch,color_scheme="dark" if dark else "light",locale="en-US",timezone_id="America/New_York",**k)
    pg=c.new_page(); pg.errs=[]
    pg.on("pageerror",lambda e:pg.errs.append("PAGEERR "+str(e))); pg.on("console",lambda m:pg.errs.append(m.text) if m.type in("error","warning") else None)
    pg.goto(URL); return pg

ok=bad=0
def chk(name,c,extra=""):
    global ok,bad
    if c: ok+=1
    else: bad+=1; print("FAIL",name,extra)
fresh(); api("POST","/api/pair/mock")
with sync_playwright() as p:
    pg=ctx(p); J=pg.evaluate; W=pg.wait_for_timeout
    cdp=pg.context.new_cdp_session(pg)
    def touch(kind,pts): cdp.send("Input.dispatchTouchEvent",{"type":kind,"touchPoints":[{"x":x,"y":y,"id":i} for i,(x,y) in enumerate(pts)]})
    def drag(x,y,x2,y2,steps=12,up=True,dt=12):
        touch("touchStart",[(x,y)])
        for i in range(1,steps+1): touch("touchMove",[(x+(x2-x)*i/steps,y+(y2-y)*i/steps)]); W(dt)
        if up: touch("touchEnd",[])
    def mid(sel,n=0):
        b=pg.locator(sel).nth(n).bounding_box(); return b["x"]+b["width"]/2,b["y"]+b["height"]/2
    def tap(sel,n=0): x,y=mid(sel,n); touch("touchStart",[(x,y)]); W(40); touch("touchEnd",[]); W(60)
    def m(sel): return J("s=>{const e=document.querySelector(s),r=e.getBoundingClientRect(),c=getComputedStyle(e);return {x:r.x,y:r.y,w:r.width,h:r.height,r:innerWidth-r.right,b:innerHeight-r.bottom,fs:c.fontSize,fw:c.fontWeight,rad:c.borderTopLeftRadius,pt:c.paddingTop,pl:c.paddingLeft,mt:c.marginTop}}",sel)
    pg.wait_for_selector(".row"); W(300)
    # geometry
    a=m('[data-chat=leo]'); chk("row h",abs(a["h"]-64)<.5,a); chk("row pad",a["pl"]=="18px" and a["pt"]=="12px",a)
    a=m('[data-chat=leo] .slot'); chk("slot",a["w"]==48 and a["x"]==18,a)
    a=m('[data-chat=leo] .face'); chk("avatar",a["w"]==34==a["h"],a)
    a=m('[data-chat=leo] .name'); chk("name",a["fs"]=="16px" and a["x"]==66,a)
    a=m('.fab'); chk("fab",a["w"]==56==a["h"],a)
    a=m('.tray'); chk("tray",a["h"]==60 and a["x"]==10 and a["b"]==8,a)
    a=m('.topbar'); chk("topbar 72",a["h"]==72,a)
    a=m('.hero'); chk("hero",a["h"]>=105 and .24<(a["h"]+72)/832<.34,a)
    a=m('.kinds .badge:not([hidden])'); chk("badge",a["h"]==17 and a["w"]<=25,a)
    # collapse
    op=lambda: J("[...document.querySelectorAll('.hero-in,.bar-title')].map(e=>+getComputedStyle(e).opacity)")
    seen=[]
    for y in range(0,190,10):
        J("y=>document.querySelector('.scroll').scrollTop=y",y); W(20); seen.append(op())
    chk("titles never both strong",all(min(o)<.35 for o in seen),seen); chk("collapsed",seen[-1][0]==0 and seen[-1][1]==1,seen[-1]); chk("expanded",op and seen[0]==[1,0],seen[0])
    W(400)
    J("document.querySelector('.scroll').scrollTop=0"); W(200)
    drag(200,500,200,420); W(900); t=J("document.querySelector('.scroll').scrollTop"); hero=J("document.querySelector('.hero').offsetHeight"); chk("settles",abs(t)<=1 or t>=hero-1,(t,hero))
    drag(200,650,200,200,8,dt=8); W(1200); t=J("document.querySelector('.scroll').scrollTop"); chk("scrolled",t>=hero-1,(t,hero))
    # return navigation keeps place
    tap('[data-chat=amma]'); W(700); chk("chat open",pg.locator(".head-in").count()==1); chk("inbox hidden",J("document.querySelector('.page').classList.contains('away')"))
    J("oneInboxBack()"); W(700); chk("scroll kept",abs(J("document.querySelector('.scroll').scrollTop")-t)<=1); chk("one page",pg.locator(".page").count()==1)
    # tabs keep collapse + place
    pg.locator(".kinds button",has_text="Transactions").click(); W(400); chk("tab title",J("document.querySelector('.hero h1').textContent")=="Transactions"); chk("tab collapsed",J("document.querySelector('.scroll').scrollTop")>=hero-1)
    pg.locator(".kinds button").first.click(); W(400); chk("tab place back",abs(J("document.querySelector('.scroll').scrollTop")-t)<=1)
    # SIM
    pg.locator("[data-sim=sim-in]").click(); W(300); chk("sim filter",pg.locator(".row").count()==5-0 or pg.locator("[data-chat=leo]").count()==0,pg.locator(".row").count()); chk("sim tap state",pg.locator("[data-sim=sim-in]").get_attribute("aria-pressed")=="true")
    pg.locator('[data-sim=""]').click(); W(300)
    J("document.querySelector('.scroll').scrollTop=0"); W(300)
    # swipe
    x,y=mid('[data-chat=leo]'); drag(80,y,260,y); W(500); chk("swipe read",api("GET","/api/chats") and not [c for c in api("GET","/api/chats") if c["id"]=="leo"][0]["unread"]); chk("still inbox",pg.locator(".head-in").count()==0)
    x,y=mid('[data-chat=amma]'); drag(300,y,120,y); W(500); chk("swipe mute",api("GET","/api/state")["settings"]["muted"].get("amma")); 
    pg.locator("#toast button").click(); W(400); chk("undo",not api("GET","/api/state")["settings"]["muted"].get("amma"))
    x,y=mid('[data-chat=amma]'); drag(80,y,110,y); W(300); chk("short swipe none",pg.locator(".head-in").count()==0)
    # hold selects, anchored
    y0=m('[data-chat=amma]')["y"]; x,y=mid('[data-chat=amma]'); touch("touchStart",[(x,y)]); W(600); touch("touchEnd",[]); W(300)
    chk("hold picks",J("document.querySelector('.hero h1').textContent")=="1 selected"); chk("rows anchored",m('[data-chat=amma]')["y"]==y0)
    tap('[data-chat=leo]'); chk("2 picked",J("document.querySelector('.hero h1').textContent")=="2 selected")
    pg.get_by_role("button",name="Select all").click(); W(100); chk("all",pg.locator(".row.picked").count()==pg.locator(".row").count())
    pg.get_by_role("button",name="Clear all").click(); W(200); chk("cleared",pg.locator(".row.picked").count()==0 and pg.locator(".tick:visible").count()==0)
    # chat: draft, focus and incoming
    tap('[data-chat=leo]'); W(700); pg.locator("#msg").click(); pg.keyboard.type("half a thou"); api("POST","/api/mock/personal"); W(500)
    chk("draft+focus kept",J("document.activeElement.id")=="msg" and pg.locator("#msg").input_value()=="half a thou"); chk("incoming shown",pg.get_by_text("Running 10 minutes late").count()>=1)
    pg.emulate_media(color_scheme="dark"); W(200); chk("dark live",J("document.documentElement.dataset.theme")=="dark" and J("document.activeElement.id")=="msg"); pg.emulate_media(color_scheme="light")
    a=m(".bub"); chk("bubble",a["rad"]=="16px" and a["pl"]=="12px" and a["fs"]=="15px" and a["h"]>=32,a); a=m(".head-in"); chk("head",a["h"]==63 and a["y"]==4 and a["rad"]=="32px",a); a=m(".go"); chk("send",a["w"]==38==a["h"],a); a=m(".in"); chk("composer",a["h"]==58,a); a=m(".head .face"); chk("head avatar",a["w"]==32,a)
    # keyboard
    pg.set_viewport_size({"width":384,"height":520}); W(500); a=m(".in"); chk("composer above keyboard",abs(a["b"])<1,a)
    last=J("[...document.querySelectorAll('.bub')].at(-1).getBoundingClientRect().bottom"); chk("last msg visible",last<a["y"],(last,a["y"])); chk("still focused",J("document.activeElement.id")=="msg")
    pg.set_viewport_size({"width":384,"height":832}); W(500)
    J("oneInboxBack()"); W(600); tap('[data-chat=leo]'); W(700); chk("draft survives",pg.locator("#msg").input_value()=="half a thou")
    pg.locator("#msg").fill("a\nb\nc\nd\ne\nf\ng\nh\ni\nj"); W(200); a=m("#msg"); chk("grows then scrolls",120<a["h"]<160,a); chk("end follows",J("(b=>b.scrollHeight-b.scrollTop-b.clientHeight)(document.querySelector('.talk'))")<2)
    # fail + retry
    pg.locator("#msg").fill("fail"); pg.locator(".go").click(); W(1200); chk("failed shown",pg.locator(".why.bad").count()==1); pg.locator(".why.bad").click(); W(200); chk("retry",pg.locator("#msg").input_value()=="fail"); pg.locator("#msg").fill("")
    # reply + react + file
    pg.locator(".msg:not(.me) .bub").first.click(button="right"); W(500); pg.get_by_role("button",name="React with 👍").click(); W(500); chk("reacted",pg.locator(".reacts .mine").count()==1)
    pg.locator(".reacts .mine").click(); W(400); chk("unreacted",pg.locator(".reacts").count()==0)
    x,y=mid(".msg:not(.me) .bub"); touch("touchStart",[(x,y)]); W(600); touch("touchEnd",[]); W(500); chk("finger hold keeps the menu open",pg.get_by_role("menuitem",name="Reply").count()==1 and pg.locator(".extra").count()==0)
    pg.get_by_role("menuitem",name="Reply").click(); W(400); chk("reply strip",pg.locator(".extra").count()==1 and J("document.activeElement.id")=="msg")
    pg.locator("#file").set_input_files({"name":"notes.pdf","mimeType":"application/pdf","buffer":b"x"*250000}); W(200); chk("file strip",pg.locator(".extra").count()==2)
    pg.locator("#msg").fill("see this"); pg.locator(".go").click(); W(300); chk("strips gone",pg.locator(".extra").count()==0); chk("doc",pg.locator(".doc").count()==1); chk("quote",pg.locator(".quote").count()>=1); W(4500)
    J("oneInboxBack()"); W(600)
    # long history
    J("document.querySelector('.scroll').scrollTop=9999"); W(200); tap('[data-chat=band]'); W(800); chk("starts at end",J("(b=>b.scrollHeight-b.scrollTop-b.clientHeight)(document.querySelector('.talk'))")<2)
    n=pg.locator(".bub").count(); J("document.querySelector('.talk').scrollTop=100"); r=J("""()=>{const b=[...document.querySelectorAll('.msg')].find(e=>e.getBoundingClientRect().top>150);window._b=b.dataset.id;return b.getBoundingClientRect().top}"""); W(700)
    r2=J("document.querySelector(`[data-id='${window._b}']`).getBoundingClientRect().top"); chk("older loaded in place",pg.locator(".bub").count()>n and abs(r-r2)<=2,(n,pg.locator(".bub").count(),r,r2))
    chk("latest button",pg.locator(".down:not([hidden])").count()==1)
    pg.locator(".down").click(); W(1500); chk("went to end",J("(b=>b.scrollHeight-b.scrollTop-b.clientHeight)(document.querySelector('.talk'))")<2 and pg.locator(".down:not([hidden])").count()==0)
    # reading older while a message arrives
    J("document.querySelector('.talk').scrollTop-=900"); W(200); pg.locator("#msg").fill("x"); s0=J("document.querySelector('.talk').scrollTop")
    J("""async()=>{const f=new FormData();f.append('tmpId','zz1');f.append('text','from elsewhere');await fetch('/api/chats/band/send',{method:'POST',headers:{'X-OneInbox-Token':token},body:f})}"""); W(500); chk("no jump",abs(J("document.querySelector('.talk').scrollTop")-s0)<=1); pg.locator("#msg").fill("")
    # quick back and forth
    J("oneInboxBack()"); W(60); J("openChat('amma')"); W(60); J("oneInboxBack()"); W(40); J("openChat('leo')"); W(900); chk("no stray pages",pg.locator(".page").count()==2,pg.locator(".page").count()); chk("right chat",J("document.querySelector('.who b').textContent")=="Leo Park"); chk("no transforms",J("getComputedStyle(document.querySelector('.page:last-child')).transform")=="none")
    J("oneInboxBack()"); W(700); chk("usable",J("!document.querySelector('.page').inert && !document.getElementById('app').inert && getComputedStyle(document.querySelector('.page')).visibility=='visible'"))
    # SIM switch on SMS
    J("openChat('amma')"); W(700); pg.locator("button.via").click(); W(500); pg.get_by_role("menuitemradio",name="Mock US").click(); W(400); chk("via changed","Mock US" in pg.locator("button.via").inner_text()); pg.locator("#msg").fill("hi amma"); pg.locator(".go").click(); W(1000); chk("sent on sim2",J("[...document.querySelectorAll('.msg.me')].at(-1).classList.contains('sim2')")); W(2500); J("oneInboxBack()"); W(600)
    # pinch
    J("openChat('leo')"); W(700); touch("touchStart",[(150,400),(230,400)]); 
    for i in range(1,11): touch("touchMove",[(150-i*3,400),(230+i*3,400)]); W(10)
    touch("touchEnd",[]); W(400); chk("pinch",api("GET","/api/state")["settings"]["textSize"]>100,api("GET","/api/state")["settings"]["textSize"]); J("saveSettings({textSize:100})"); J("oneInboxBack()"); W(600)
    # settings
    pg.get_by_role("button",name="Settings").click(); W(600); pg.get_by_role("switch",name="Keep promotions out of All").click(); W(300); chk("toggle saved",api("GET","/api/state")["settings"]["hidePromos"]==False)
    pg.get_by_role("button",name="Swipe left").click(); W(500); pg.get_by_role("menuitemradio",name="Call").click(); W(400); chk("choice saved",api("GET","/api/state")["settings"]["swipeLeft"]=="call"); chk("choice shown","Call" in pg.get_by_role("button",name="Swipe left").inner_text())
    pg.get_by_role("button",name="Theme").scroll_into_view_if_needed(); W(500); s0=J("document.querySelector('.page.under .scroll').scrollTop"); pg.get_by_role("button",name="Theme").click(); W(400); pg.get_by_role("menuitemradio",name="Dark").click(); W(400); chk("theme set in place",J("document.documentElement.dataset.theme")=="dark" and abs(J("document.querySelector('.page.under .scroll').scrollTop")-s0)<2)
    pg.locator("#size").evaluate("e=>{e.value=130;e.dispatchEvent(new Event('input'));e.dispatchEvent(new Event('change'))}"); W(300); chk("size saved",api("GET","/api/state")["settings"]["textSize"]==130)
    pg.get_by_text("Phone goes offline").click(); W(300); J("oneInboxBack()"); W(700); chk("promos now in All",pg.locator("[data-chat=shop]").count()==1); chk("offline note",pg.locator(".note").count()==1); api("POST","/api/mock/online"); W(300); chk("note gone",pg.locator(".note").count()==0)
    # tabs
    pg.get_by_role("button",name="Add a tab").evaluate("e=>e.click()"); W(400); pg.locator("#tab").fill("Family"); pg.keyboard.press("Enter"); W(700); chk("tab made",J("document.querySelector('.hero h1').textContent")=="Family",J("document.querySelector('.hero h1').textContent")); chk("empty tab",pg.get_by_text("Nothing here").count()==1)
    J("inbox.choose('all','')"); W(300); pg.locator('[data-chat=amma]').click(button="right"); W(200); pg.get_by_role("button",name="Add to tab").click(); W(400); pg.get_by_role("switch",name="Family").click(); W(300); pg.get_by_role("button",name="Done").click(); W(400); J("inbox.choose(ownTabs()[0][0],'')"); W(300); chk("chat in tab",pg.locator(".row").count()==1)
    pg.get_by_role("button",name="Settings").click(); W(700); pg.get_by_role("button",name="Family").click(); W(400); pg.locator("#tab").fill("Home"); pg.get_by_role("button",name="Save").click(); W(500); chk("renamed",api("GET","/api/state")["settings"]["categories"][0]["name"]=="Home")
    pg.get_by_role("button",name="Home").click(); W(400); pg.get_by_role("button",name="Remove").click(); W(500); chk("removed",api("GET","/api/state")["settings"]["categories"]==[]); J("oneInboxBack()"); W(600); chk("back on All",J("document.querySelector('.hero h1').textContent")=="All chats")
    # search restore
    J("document.querySelector('.scroll').scrollTop=9999"); W(500); s0=J("document.querySelector('.scroll').scrollTop"); pg.get_by_role("button",name="Search",exact=True).click(); pg.keyboard.type("nair"); W(200); chk("search people",pg.locator(".row").count()==1,pg.locator(".row").count()); J("oneInboxBack()"); W(300); chk("search restores",abs(J("document.querySelector('.scroll').scrollTop")-s0)<=1 and J("filter.text")=="")
    # new group
    pg.get_by_role("button",name="New chat").click(); W(700); pg.locator("#who").fill("+1 213 555 0199"); pg.get_by_text("Use this number").click(); W(100); pg.locator(".page:last-child .row",has_text="Dana").click(); pg.locator("#gname").fill("Trip"); pg.get_by_role("button",name="Start group").click(); W(1200); chk("group opened",J("document.querySelector('.who b').textContent")=="Trip"); chk("say hello",pg.get_by_text("No messages yet").count()==1)
    # sign out
    J("oneInboxBack()"); W(600); pg.get_by_role("button",name="Settings").click(); W(600); pg.get_by_role("button",name="Sign out").click(); W(400); pg.locator(".acts .bad").click(); W(600); chk("signed out",pg.get_by_text("Use a mock account").count()==1 and pg.locator(".page").count()==1); chk("body bg reset",not J("document.body.classList.contains('under')"))
    print("errors",[e for e in pg.errs if "404" not in e]); print(ok,"passed",bad,"failed")
RUN.terminate()
sys.exit(1 if bad else 0)
