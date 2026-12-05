#!/usr/bin/env bash
# Install the pinned public AutoDock tutorial outside the repo.
set -euo pipefail
dest="$HOME/medimind-lab-tools"
mkdir -p "$dest/bin" "$dest/1iep"
curl --fail --location --silent --show-error --max-time 120 \
  https://github.com/forlilab/AutoDock-Vina/releases/download/v1.2.7/vina_1.2.7_linux_x86_64 -o "$dest/bin/vina"
echo "f31f774f723bba7bbe6e9d1c47577020eea9a8da16424284c043d22593570644  $dest/bin/vina" | sha256sum -c -
chmod +x "$dest/bin/vina"
cd "$dest/1iep"
for name in 1iep_ligand.pdbqt 1iep_receptor.pdbqt 1iep_receptor.box.txt; do
  curl --fail --location --silent --show-error --max-time 60 \
    "https://raw.githubusercontent.com/forlilab/AutoDock-Vina/bb64e5e26b520569a86360d69248069b5e665b3f/example/basic_docking/solution/$name" -o "$name"
done
curl -fLsS --max-time 60 https://files.rcsb.org/download/1FKF.pdb -o "$dest/1fkf.pdb"
echo "0f1773ef6f462130abf13cb6b62a4c51c83b265c005c8d9c37c8dc0836fecd27  $dest/1fkf.pdb" | sha256sum -c -
sha256sum *
"$dest/bin/vina" --version
