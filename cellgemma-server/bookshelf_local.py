"""Synchronize the public renal notebook with Microsoft Discovery's local SOMA provider."""
import argparse
from contextlib import contextmanager
from discovery_review import review, write_json
import hashlib
import http.client
import json
import os
from pathlib import Path
import queue
import re
import shutil
import socket
import subprocess
import threading
import time
from urllib.parse import urlsplit


@contextmanager
def worker(project):
    install = Path(os.environ["LOCALAPPDATA"]) / "Programs/Discovery App/1.0.1/extensions/ms-discovery.studio-1.0.1/dist/dx-worker"
    env = {k:v for k,v in os.environ.items() if not k.startswith(("AZURE_", "OPENAI_", "GH_", "GITHUB_", "COPILOT_"))}
    with subprocess.Popen([install/"dx-worker.exe"], cwd=project, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True, encoding="utf-8",env=env) as proc:
        responses = queue.Queue()
        def receive():
            for line in proc.stdout:
                try:
                    value=json.loads(line)
                    if isinstance(value,dict) and "id" in value:
                        responses.put(value)
                except ValueError:
                    continue
        threading.Thread(target=receive,daemon=True).start()
        def rpc(n,method,data):
            proc.stdin.write(json.dumps({"id":n,"method":method,"params":data})+"\n")
            proc.stdin.flush()
            limit=time.monotonic()+35
            while time.monotonic()<limit:
                msg=responses.get(timeout=max(.01,limit-time.monotonic()))
                if msg.get("id")==n:
                    if msg.get("error"):
                        raise RuntimeError("Discovery operation failed: "+method)
                    return msg["result"]
            raise TimeoutError(method)
        try:
            rpc(1,"init",{"workspacePath":str(project)})
            with socket.socket() as sock:
                sock.bind(("127.0.0.1",0))
                port=sock.getsockname()[1]
            info=rpc(2,"serve-rest",{"port":port})
            origin=urlsplit(info["url"])
            if origin.scheme!="http" or origin.hostname not in ("127.0.0.1","localhost") or origin.port!=port:
                raise ValueError("Invalid local origin")
            def request(method,path,body=None):
                connection=http.client.HTTPConnection(origin.hostname,port,timeout=90)
                try:
                    connection.request(method,origin.path.rstrip("/")+path+"?api-version=2026-10-01-preview",
                                       json.dumps(body) if body is not None else None,
                                       {"Authorization":"Bearer "+info["capabilityToken"],"Content-Type":"application/json"})
                    r=connection.getresponse()
                    raw=r.read(800001)
                    if len(raw)>800000:
                        raise ValueError("Oversized Discovery response")
                    if r.status>=300:
                        raise RuntimeError(f"Discovery {method} {path}: {r.status} "+raw.decode(errors="replace")[:230])
                    return json.loads(raw) if raw else {}
                finally:
                    connection.close()
            yield request
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.terminate()


def sync(document):
    project=Path(os.environ["LOCALAPPDATA"])/"MedimindNexus"/"DiscoveryRenal"
    project.mkdir(parents=True,exist_ok=True)
    public = project/"renal-review.md"
    content=document.read_bytes()
    if len(content)>80000:
        raise ValueError("Unexpected public report size")
    semantic=re.sub(rb"(?m)^Revue du [^\r\n]+",b"",content)
    stamp=hashlib.sha256(b"renal-review-v2:"+semantic).hexdigest()
    marker=project/"last-index.sha256"
    agent_dir=project/".github"/"agents"
    agent_dir.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(Path(__file__).resolve().parents[1]/".github/agents/renal-evidence.agent.md",agent_dir/"renal-evidence.agent.md")
    if marker.is_file() and marker.read_text()==stamp and public.exists() and (project/".discovery").is_dir():
        cached=project/"retrieved-passage.json"
        if cached.exists():
            passage=json.loads(cached.read_text(encoding="utf-8"))["passage"]
            return {"cached":True,"proposal":review(project,passage)}
    public.write_bytes(content)
    name="medimind-renal"
    base="/knowledgeBases/"+name
    with worker(project) as request:
        # SOMA supports local structural/keyword retrieval without a model route.
        request("PUT",base+"/versions/%40latest",{"description":"Veille rénale publique", "providerConfigs":[{"providerId":"soma"}]})
        request("POST",base+":addContent",{"sources":[{"sourceType":"file","uri":str(public)}]})
        result=request("POST","/knowledgeBases/:search",{"query":"tacrolimus mycophénolate","maxResults":5,
                       "shelfId":name})
        hits=[r for r in result.get("items",[]) if "tacrolimus" in r.get("content","").lower()]
        if not hits:
            raise RuntimeError("Discovery did not return the indexed report")
    # Expand the matched excerpt to its own public source for study identifiers.
    passage=("\n".join(r["content"] for r in hits)[:600]+"\n"+content.decode("utf-8"))[:6000]
    write_json(project/"retrieved-passage.json",{"passage":passage})
    marker.write_text(stamp)
    return {"cached":False,"passages":len(hits),"provider":"soma","proposal":review(project,passage)}


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("public_report",type=Path)
    document=parser.parse_args().public_report
    result=sync(document)
    write_json(document.parent.parent/"next-research.json",result["proposal"])
    print(json.dumps(result))
