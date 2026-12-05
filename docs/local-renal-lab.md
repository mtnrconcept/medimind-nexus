# Laboratoire de recherche local

Le carnet rénal étudie trois comparaisons pédiatriques dans les formes à rechutes fréquentes ou corticodépendantes du syndrome néphrotique. Le carnet CellGemma conserve sa campagne rétrospective distincte sur des données cellulaires humaines. Les résultats servent à formuler des questions de recherche. Une décision thérapeutique exige une évaluation expérimentale et clinique appropriée.

## Cycle de recherche

1. Le service vérifie quatre résumés Europe PMC et deux enregistrements ClinicalTrials.gov. Chaque extraction examinée est liée à l’empreinte du résumé, à la population, au comparateur et au critère mesuré. Une modification du résumé ou une rétractation suspend son utilisation. Une panne conserve la lecture précédente avec son statut périmé.
2. Le carnet classe les questions selon la concordance des résultats, les risques rapportés et les preuves examinées. Il garde les publications nouvellement repérées dans une liste à expertiser. Il n’additionne pas les effets à six et douze mois.
3. Le fournisseur SOMA de Microsoft Discovery indexe le document public. Un agent de revue reçoit le passage retrouvé et son document source. Le moteur Copilot livré avec Discovery fonctionne en mode hors ligne avec Qwen2.5 sur Ollama. Sa seule sortie exploitable est un identifiant de comparaison, de référence et de recherche de sécurité ou de réplication. Le moteur vérifie ces identifiants avant de changer une requête.
4. SQLite conserve les observations, les erreurs, le cache et jusqu’à 180 versions distinctes du carnet. Deux requêtes publiques au maximum s’exécutent en parallèle. Le planificateur réveille le service chaque heure. Les sources ont un délai de réutilisation de 24 heures et une nouvelle tentative après une heure d’échec.

L’interface du carnet de recherche CellGemma lit également le rapport rénal depuis le service de campagnes authentifié. La veille rénale Windows et la veille A549 ont des commandes de pause séparées.

## Station et budget

Sur Windows, Microsoft Discovery 1.0.1, Python et WSL Ubuntu 24.04 hébergent les services. Le dossier dédié est `%LOCALAPPDATA%/MedimindNexus/DiscoveryRenal`. L’agent utilise uniquement `127.0.0.1:11581`, avec `COPILOT_OFFLINE=true`. Le modèle Ollama local `qwen2.5:1.5b` est préparé sous `%LOCALAPPDATA%/MedimindNexus/renal-models`. L’indexation et la recherche utilisent le processus Discovery local. Les services Azure, les inférences Copilot hébergées et la soumission à un processeur quantique physique sont absents de ce parcours. L’électricité et le stockage restent à la charge de la station.

Dans la racine du dépôt, `cellgemma-server/renal_watch.ps1 -Register` installe la tâche utilisateur. Une exécution de `cellgemma-server/renal_watch.ps1` reproduit le cycle. La tâche reprend à l’ouverture de session et dépend d’un PC disponible. Pour la suspendre, utiliser `Disable-ScheduledTask -TaskName MediMindNexus-RenalResearch`. `Enable-ScheduledTask` permet de la reprendre. Le carnet et ses archives sont conservés. Une indisponibilité du moteur de langage laisse la revue déterministe utilisable.

## Contrôles de calcul

| Contrôle | Mesure |
| --- | --- |
| AutoDock Vina 1.2.7 | Redocking du complexe public 1IEP. Comparaison des coordonnées de la première pose avec les atomes lourds de la référence, sans correction de symétrie. |
| Boltz-2 2.2.1 | Prédiction en séquence unique du complexe humain FKBP12–FK506. Alignement des carbones alpha sur 1FKF puis comparaison des atomes du ligand. Un recouvrement avec les données d’entraînement est possible. |
| Microsoft QDK 1.34.0 | Comparaison d’une estimation simulée et de la solution analytique d’un hamiltonien à deux niveaux. Le chronométrage inclut l’initialisation du simulateur. |
| CellGemma | Campagnes GPU et comparaison aux mesures publiques selon le protocole de la PR 54. Les répétitions informatiques sont comptées séparément des réplications biologiques. |

`prepare_structure_controls.sh` prépare les références Vina et PDB. Employer un environnement Python isolé pour le QDK et un second pour Boltz. Sur cette station, les interpréteurs sont respectivement `~/medimind-lab-tools/bin/python` et `~/medimind-boltz/bin/python`. Lancer `cellgemma-server/compute_controls.py qdk`, `vina` ou `boltz` avec l’interpréteur correspondant. Le premier calcul Boltz télécharge plusieurs gigaoctets de poids et de données publiques. Pour comparer une structure déjà produite pour ce contrôle, passer `boltz --compare-existing chemin.cif`. Les artefacts et leurs empreintes sont conservés sous `~/medimind-cellgemma/research-lab/controls`. Un score de structure ne modifie aucun niveau de preuve clinique.

Le choix CPU/GPU pour Boltz utilise la compatibilité CUDA et les ressources libres, puis les durées des contrôles comparables lorsqu’elles existent. Le contrôle numérique QDK reste indépendant. Une comparaison favorable à un simulateur ne déclenche aucune dépense.

## Vérification

Depuis `cellgemma-server`, exécuter `python -m unittest test_renal_lab test_discovery test_campaign -q` avec les dépendances du service. Les entrées et sorties de l’API existante gardent leur authentification. La PR ne modifie ni schéma Supabase ni secrets. Pour revenir à la version précédente, suspendre la tâche rénale et revenir sur le commit applicatif.
