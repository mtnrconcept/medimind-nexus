"""Run Discovery's packaged Copilot runtime in offline mode on a public Bookshelf passage."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

MODEL="qwen2.5:1.5b"
PORT=11581
TOPICS={"tac-mmf":{"40354041","42704437"}, "rtx-tac":{"29913001"}, "rtx-placebo":{"24965823"}}
FOCUS={"safety":1,"replication":2}

def validate(choice, eligible):
    match=re.fullmatch(r"(tac-mmf|rtx-tac|rtx-placebo)\s*\|\s*(safety|replication)\s*\|\s*([0-9]{8})",choice.strip(),re.I)
    if match:
        topic,focus,pmid=(p.lower() for p in match.groups())
        if pmid in eligible and pmid in TOPICS[topic]:
            return {"topic":topic,"focus":FOCUS[focus],"pmid":pmid}
    raise ValueError("Proposition non conforme ou référence absente du passage.")

def write_json(path,value):
    temp=path.with_suffix(".tmp")
    temp.write_text(json.dumps(value,ensure_ascii=False),encoding="utf-8")
    temp.replace(path)

def versions():
    conn=http.client.HTTPConnection("127.0.0.1",PORT,timeout=3)
    try:
        conn.request("GET","/api/tags")
        res=conn.getresponse()
        if res.status!=200:
            raise OSError("Ollama indisponible")
        return {r["name"]:r["digest"] for r in json.loads(res.read(100000))["models"]}
    finally:
        conn.close()

def review(project,passage):
    eligible=sorted(p for ids in TOPICS.values() for p in ids if p in passage)
    if not eligible:
        raise ValueError("Aucune référence évaluée retrouvée dans Bookshelf")
    model_dir=Path(os.environ["LOCALAPPDATA"])/"MedimindNexus/renal-models"
    profile=project/".github/agents/renal-evidence.agent.md"
    loc=Path(os.environ["LOCALAPPDATA"])/"Programs/Discovery App/1.0.1/extensions/ms-discovery.studio-1.0.1/dist"
    cli=loc/"clio-plugin/plugins/clio/bin/windows-x64/runtimes/win-x64/native/copilot.exe"
    env={k:v for k,v in os.environ.items() if not k.startswith(("COPILOT_","GITHUB_","GH_","AZURE_","OPENAI_","OLLAMA_"))}
    env.update(COPILOT_OFFLINE="true",COPILOT_PROVIDER_TYPE="openai",COPILOT_PROVIDER_BASE_URL=f"http://127.0.0.1:{PORT}/v1",
               COPILOT_MODEL=MODEL,COPILOT_PROVIDER_MAX_PROMPT_TOKENS="8192",COPILOT_PROVIDER_MAX_OUTPUT_TOKENS="160",
               COPILOT_HOME=str(project/".research-agent"),COPILOT_TELEMETRY="off",
               OLLAMA_HOST=f"127.0.0.1:{PORT}",OLLAMA_MODELS=str(model_dir),OLLAMA_NO_CLOUD="1",OLLAMA_KEEP_ALIVE="30s",
               OLLAMA_CONTEXT_LENGTH="8192",OLLAMA_NUM_PARALLEL="1")
    owned=None
    try:
        try:
            available=versions()
        except OSError:
            ollama=shutil.which("ollama")
            if not ollama or not model_dir.is_dir():
                raise RuntimeError("Modèle local indisponible")
            owned=subprocess.Popen([ollama,"serve"],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            for _ in range(10):
                time.sleep(1)
                try:
                    available=versions()
                    break
                except OSError:
                    continue
            else:
                raise RuntimeError("Service local indisponible")
        if MODEL not in available:
            raise RuntimeError("Modèle de revue absent du serveur local")
        normalized=re.sub(r"Revue du [^\n]+","",passage)
        fingerprint=hashlib.sha256((normalized+profile.read_text(encoding="utf-8")+available[MODEL]).encode()).hexdigest()
        path=project/"next-research.json"
        if path.exists() and (stored:=json.loads(path.read_text(encoding="utf-8"))).get("fingerprint")==fingerprint:
            return stored
        choices=[f"{topic}|{focus}|{p}" for topic,ids in TOPICS.items() for p in sorted(ids & set(eligible)) for focus in FOCUS]
        menu={chr(65+i):choice for i,choice in enumerate(choices)}
        options="\n".join(f"{letter} = {choice}" for letter,choice in menu.items())
        prompt=("You review research evidence. Choose one follow-up query focusing on an unresolved risk or discrepancy. "
                "The options encode the comparison, follow-up and study ID. "
                "Public evidence:\n"+passage[:6000]+"\nChoices:\n"+options+
                "\nReply with ONE letter from the menu. Output the letter only, e.g. A.")
        call=subprocess.run([cli,"--agent","renal-evidence","--available-tools=","--disable-builtin-mcps","--no-auto-update",
                             "--no-ask-user","--stream","off","-s","-p",prompt],env=env,cwd=project,
                            capture_output=True,encoding="utf-8",errors="replace",timeout=150)
        if call.returncode:
            raise RuntimeError("Échec du moteur Discovery hors ligne · "+call.stderr[-260:])
        answer=call.stdout.strip().strip(" `*.").upper()
        choice=validate(menu.get(answer,call.stdout),eligible)
        stored={**choice,"fingerprint":fingerprint,"model":MODEL,"weights":available[MODEL],"reviewed_at":time.time()}
        write_json(path,stored)
        return stored
    finally:
        if owned:
            owned.terminate()
            owned.wait(timeout=10)
