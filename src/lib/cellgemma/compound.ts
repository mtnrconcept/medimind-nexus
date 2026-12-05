import type {RDKitLoader, RDKitModule} from '@rdkit/rdkit';

let runtime: Promise<RDKitModule> | undefined;
export function loadChemistry(): Promise<RDKitModule> {
  if (!runtime) runtime = import('@rdkit/rdkit').then(mod => {
    const init = (mod.default || mod) as unknown as RDKitLoader;
    return init({locateFile: () => '/RDKit_minimal.wasm'});
  }).catch(e => {runtime = undefined; throw e;});
  return runtime;
}

const references: Record<string,string> = {
  vorinostat: 'C1=CC=C(C=C1)NC(=O)CCCCCCC(=O)NO',
  panobinostat: 'Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1',
};
export function inspectCompound(kit: RDKitModule, name: string, smiles: string) {
  const mol = smiles.trim() && smiles.length <= 400 ? kit.get_mol(smiles.trim()) : null;
  if (!mol) throw Error('La structure SMILES est illisible.');
  try {
    const canonical = mol.get_smiles();
    const key = name.trim().toLowerCase();
    const known = Object.prototype.hasOwnProperty.call(references,key) ? references[key] : undefined;
    if (known) {
      const reference = kit.get_mol(known);
      try { if (!reference || reference.get_smiles() !== canonical) throw Error('La structure ne correspond pas à la molécule de référence.'); }
      finally { reference?.delete(); }
    }
    const d = JSON.parse(mol.get_descriptors());
    if (![d.amw,d.tpsa,d.NumHBD,d.NumHBA].every(Number.isFinite)) throw Error('Descripteurs incomplets.');
    return {engine:'RDKit', version:kit.version(), canonical_smiles:canonical, molecular_weight_g_mol:d.amw as number,
      surface_angstrom2:d.tpsa as number, hydrogen_donors:d.NumHBD as number, hydrogen_acceptors:d.NumHBA as number,
      reference_identity:known ? 'catalog_match' : 'structure_only'};
  } finally { mol.delete(); }
}
