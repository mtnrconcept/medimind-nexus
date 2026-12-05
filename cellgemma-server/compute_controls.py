"""Reproducible, fixed local controls. No cloud credentials, provider SDK or arbitrary targets."""
import argparse
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import tempfile
import time
from importlib.metadata import version

ROOT = Path(__file__).parent
TOOLS = Path.home() / "medimind-lab-tools"
OUTPUT = Path.home() / "medimind-cellgemma" / "research-lab" / "controls"
VINA_HASHES = {
    "bin/vina":"f31f774f723bba7bbe6e9d1c47577020eea9a8da16424284c043d22593570644",
    "1iep/1iep_ligand.pdbqt":"15fb35648d8c18c70317842f3a0631b73a19429c710a037ab07310084d579bb8",
    "1iep/1iep_receptor.box.txt":"3dff08200b5b9c2ca0932c832c9dffc5823b39caec6c92f76be5f7c5ea49d8de",
    "1iep/1iep_receptor.pdbqt":"f13cf3b36f61d87c3b58983e0b8ecf1c3456a685eb86dfe9ccfb139c7bdc2586",
}

def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def vina():
    with tempfile.TemporaryDirectory() as tmp:
        pose = Path(tmp) / "pose.pdbqt"
        data = TOOLS / "1iep"
        subprocess.run([TOOLS/"bin/vina","--receptor",data/"1iep_receptor.pdbqt","--ligand",data/"1iep_ligand.pdbqt",
                        "--config",data/"1iep_receptor.box.txt","--seed","41","--cpu","2","--exhaustiveness","8",
                        "--out",pose], timeout=600,check=True,stdout=subprocess.DEVNULL)
        lines = pose.read_text().split("ENDMDL",1)[0].splitlines()
        affinity = next(float(s.split()[3]) for s in lines if s.startswith("REMARK VINA RESULT:"))
        def coords(rows):
            return {int(s[6:11]):[float(s[i:i+8]) for i in (30,38,46)] for s in rows
                    if s.startswith(("ATOM  ","HETATM")) and s.split()[-1] not in ("H","HD","HS")}
        predicted, observed = coords(lines), coords((data/"1iep_ligand.pdbqt").read_text().splitlines())
        if not predicted or predicted.keys() != observed.keys() or not math.isfinite(affinity):
            raise ValueError("invalid_docking_pose")
        rmsd = math.sqrt(statistics.mean(math.dist(v,observed[k])**2 for k,v in predicted.items()))
        archive(pose,".pdbqt")
        return {"control":"1IEP ABL/imatinib","device":"cpu","vina_kcal_mol":affinity,
                "heavy_atom_rmsd_angstrom":round(rmsd,3),"symmetry_correction":False,"evidence":"computational_control"}


def quantum():
    start = time.perf_counter()
    # Analytic ground-state energy of a two-level toy Hamiltonian H = 0.8 Z + 0.6 X.
    exact = -math.hypot(.8,.6)
    cpu = time.perf_counter()-start
    start = time.perf_counter()
    from qdk import qsharp
    qsharp.set_quantum_seed(41)
    qsharp.eval("""operation Probe(theta : Double, x : Bool) : Bool {
        use q = Qubit(); Ry(theta, q); if x { H(q); } return MResetZ(q) == One;
    }
    operation Count(theta : Double, x : Bool, shots : Int) : Int {
        mutable count = 0;
        for _ in 1..shots { if Probe(theta, x) { set count += 1; } }
        return count;
    }""")
    theta = math.atan2(-.6,-.8)
    def expectation(axis):
        count=qsharp.eval(f"Count({theta}, {axis}, 2048)")
        return 1-2*count/2048
    estimate = .8*expectation("false") + .6*expectation("true")
    elapsed = time.perf_counter()-start
    return {"control":"two-level Hamiltonian","qdk_version":version("qdk"),"shots_per_basis":2048,
            "exact_energy":exact,"sampled_energy":estimate,"absolute_error":abs(estimate-exact),
            "cpu_seconds":cpu,"qdk_local_seconds":elapsed,"selected":"cpu" if cpu<=elapsed or abs(estimate-exact)>.05 else "qdk_local",
            "physical_qpu":False,"evidence":"numerical_benchmark"}


def boltz(device):
    # Compare against a held-out experimental structure; no template supplied to the model.
    data = ROOT / "benchmarks/fkbp12-fk506.yaml"
    cache = Path.home()/".boltz"
    with tempfile.TemporaryDirectory() as tmp:
        binary=Path(os.sys.executable).with_name("boltz")
        runner=[os.sys.executable,ROOT/"boltz_cpu_control.py"] if device=="cpu" else [binary,"predict"]
        subprocess.run([*runner,data,"--model","boltz2","--accelerator",device,"--devices","1",
                        "--recycling_steps","2","--sampling_steps","64","--seed","41","--num_workers","0","--no_kernels","--out_dir",tmp,"--cache",cache],
                       timeout=3600,check=True,env={**os.environ,"OMP_NUM_THREADS":"2","MKL_NUM_THREADS":"2"})
        cif, = Path(tmp).rglob("*_model_0.cif")
        metrics=compare_structure(cif,device)
        metrics.update(sampling_steps=64,recycling_steps=2,precision="fp32" if device=="cpu" else "bf16-mixed")
        metrics["artifact"]=archive(cif,".cif")
        return metrics


def compare_structure(cif,device):
    from Bio.PDB import MMCIFParser, PDBParser, Superimposer
    import numpy as np
    model=MMCIFParser(QUIET=True).get_structure("prediction",cif)[0]
    ref=PDBParser(QUIET=True).get_structure("reference",TOOLS/"1fkf.pdb")[0]
    def protein(chain):
        return [r for r in chain if r.id[0]==" " and "CA" in r]
    obs,pred=protein(ref["A"]),protein(model["A"])
    if [r.resname for r in obs] != [r.resname for r in pred] or len(obs)<100:
        raise ValueError("unaligned_FKBP12")
    align=Superimposer()
    align.set_atoms([r["CA"] for r in obs],[r["CA"] for r in pred])
    rot,tran=align.rotran
    def ligand(struct):
        residue, = [r for r in struct.get_residues() if r.resname=="FK5"]
        return {a.name:a.coord for a in residue if a.element not in ("H","D")}
    a,b=ligand(ref),ligand(model)
    if a.keys()!=b.keys() or not a:
        raise ValueError("unmatched_FK506_atoms")
    rmsd=float(np.sqrt(np.mean([np.sum((b[k]@rot+tran-a[k])**2) for k in a])))
    return {"control":"1FKF FKBP12/tacrolimus","device":device,"ca_rmsd_angstrom":float(align.rms),
            "ligand_rmsd_angstrom":rmsd,"experimental_reference":"1FKF","msa":"single sequence",
            "evidence":"retrospective_structure_comparison","training_overlap":"possible"}


def archive(path, suffix):
    directory=OUTPUT/"artifacts"
    directory.mkdir(exist_ok=True)
    target=directory/(digest(path)+suffix)
    if not target.exists():
        pending=target.with_suffix(".tmp")
        shutil.copyfile(path,pending)
        pending.replace(target)
    return target.name


def select_device(requested):
    import torch
    available=["cpu"]
    if torch.cuda.is_available() and torch.cuda.mem_get_info()[0] >= 6*1024**3:
        available.append("gpu")
    if requested != "auto":
        if requested not in available:
            raise RuntimeError("Insufficient local resources for requested device")
        return requested
    # Compare only the same structure protocol and code revision. A route with
    # an unacceptable pose cannot win a benchmark on elapsed time alone.
    measured=[]
    for device in available:
        previous=OUTPUT/("boltz-"+device+".json")
        if previous.exists():
            row=json.loads(previous.read_text())
            m=row["metrics"]
            if (row["inputs"]["code"]==digest(Path(__file__)) and row["inputs"]["experiment"]==digest(ROOT/"benchmarks/fkbp12-fk506.yaml")
                    and row["inputs"]["torch"]==version("torch") and row["inputs"]["boltz"]==version("boltz")
                    and m["ca_rmsd_angstrom"]<=3 and m["ligand_rmsd_angstrom"]<=3):
                measured.append((row["elapsed_seconds"], device))
    return min(measured)[1] if measured else available[-1]


def run(name,requested="auto", prediction=None):
    OUTPUT.mkdir(parents=True,exist_ok=True)
    inputs={"code":digest(Path(__file__)), "machine":platform.node(), "system":platform.platform(),"control":name}
    device=None
    if name=="vina":
        for path,expected in VINA_HASHES.items():
            if digest(TOOLS/path)!=expected:
                raise ValueError("unexpected_vina_control")
        inputs["files"]=VINA_HASHES
    elif name=="qdk":
        inputs["qdk"]=version("qdk")
    elif name=="boltz":
        device=select_device(requested) if prediction is None else "archived"
        inputs.update(cpu_adapter=digest(ROOT/"boltz_cpu_control.py"),device=device,boltz=version("boltz"), torch=version("torch"), experiment=digest(ROOT/"benchmarks/fkbp12-fk506.yaml"),
                      reference=digest(TOOLS/"1fkf.pdb"))
        if prediction is not None:
            inputs["prediction_sha256"]=digest(prediction)
        for filename in ("boltz2_conf.ckpt","mols.tar"):
            inputs[filename]=digest(Path.home()/".boltz"/filename)
    key=hashlib.sha256(json.dumps(inputs,sort_keys=True).encode()).hexdigest()
    with (OUTPUT/(name+".lock")).open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        path=OUTPUT/(name+".json")
        if path.exists() and (old:=json.loads(path.read_text())).get("key")==key:
            return old
        start=time.monotonic()
        if prediction is not None:
            metrics=compare_structure(prediction,device)
            metrics["artifact"]=archive(prediction,".cif")
        else:
            metrics={"vina":vina,"qdk":quantum,"boltz":lambda:boltz(device)}[name]()
        result={"key":key,"inputs":inputs,"metrics":metrics,
                "elapsed_seconds":round(time.monotonic()-start,3),"at":time.time()}
        pending=path.with_suffix(".tmp")
        pending.write_text(json.dumps(result,allow_nan=False))
        pending.replace(path)
        if name=="boltz" and prediction is None:
            history=OUTPUT/("boltz-"+device+".json")
            pending=history.with_suffix(".tmp")
            pending.write_text(json.dumps(result,allow_nan=False))
            pending.replace(history)
        return result

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("control",choices=["qdk","vina","boltz"])
    parser.add_argument("--device",choices=["auto","cpu","gpu"],default="auto")
    parser.add_argument("--compare-existing",type=Path,help="Score an existing prediction of the fixed 1FKF control")
    args=parser.parse_args()
    if args.compare_existing and args.control!="boltz":
        parser.error("--compare-existing requires the 1FKF Boltz control")
    print(json.dumps(run(args.control,args.device,args.compare_existing),allow_nan=False))
