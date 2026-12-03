# CellGemma — laboratory integration

CellGemma is a Google DeepMind **experimental**, non-conversational single-cell perturbation model. It is not validated for diagnosis, prescribing, medical risk scoring or drug efficacy in humans. Its outputs remain isolated from patient records, cross-patient matching and clinical reasoning.

## Implemented components

- `src/pages/CellGemmaLab.tsx` — protected **Research → CellGemma** lab. A user with application role `admin` can configure a public-cell control and either the official Tahoe drug example or K562 knockdown example. Results show up/down residual genes and reconstructed gene-expression differences.
- `supabase/functions/cellgemma-research` — authenticated, admin-authorized Supabase HTTPS gateway. It validates all fields, rejects patient context and non-supported dataset/perturbation pairs, restricts request and output size, and returns only computational hypotheses. `CELLGEMMA_RESEARCH_ENABLED` defaults to off.
- `cellgemma-server/main.py` — isolated FastAPI GPU inference service using the official CellGemma model checkpoint, control samples, mean-delta baselines and assay-specific pretrained expression decoders. Requires a private Bearer token; inference is separately disabled by default.
- `tests/cellgemma-research.test.ts` and `cellgemma-server/test_main.py` — schema, authorization, fail-closed behavior and decoder regression tests using a controlled mock (they do **not** demonstrate a real model prediction).

### Processing

Public control cell expression + perturbation metadata → CellGemma Gemma 4 E4B → signed residual differentially expressed genes → dataset-specific ExpressionDecoder → estimated experimental expression. No personal health data is part of the contract.

Two demos are wired to *actual* official public controls:

| Mode | Dataset | Perturbation | Example |
| --- | --- | --- | --- |
| Drug screen | `tahoe` | Drug name, SMILES, concentration in µM | Panobinostat |
| Gene knockdown | `k562` | Gene present in official `kg_sentences.json` | MYC |

These are supported example tasks, **not treatment recommendations**. The demo requires downloading the actual official weights before inference; no sample output is fabricated.

## Model / GPU deployment

1. Allocate a **dedicated**, secured GPU host, not Vercel or a Supabase Edge Function. The model repository contains approximately 15.6 GB of weights and related experimental resources. Full bfloat16 inference requires about 18 GB GPU VRAM. Four-bit bitsandbytes quantization can reduce usage but must be tested for available VRAM, CUDA and prediction quality. RTX 3080 10 GB is not a verified compatible production configuration.
2. Use Python 3.12, CUDA-enabled PyTorch, a **Gemma 4-compatible** version of Transformers and bitsandbytes. Never use a Transformers version without `gemma4_text` support. Use `cellgemma-server/requirements.txt` for application dependencies and install PyTorch from the CUDA wheel index appropriate to the host. Keep dependencies isolated in a virtual environment.
3. Serve `cellgemma-server/main.py` through Uvicorn bound to localhost behind a TLS reverse proxy or private access gateway. **Do not expose Uvicorn or the model weights to the public internet.**
4. Provision `CELLGEMMA_INFERENCE_TOKEN` on the GPU server and the matching Supabase Edge secret. Configure `CELLGEMMA_INFERENCE_URL` on Supabase as a URL with an **HTTPS** origin and the exact `/predict` route. Do not copy either secret into source code, frontend variables, browser requests or logs.
5. Only after an authenticated real inference succeeds with the two official examples and a reference comparison, set `CELLGEMMA_ALLOW_INFERENCE=true` on the GPU server and `CELLGEMMA_RESEARCH_ENABLED=true` in Supabase. Until then both flags must remain **false**.
6. Deploy `cellgemma-research` with JWT verification **enabled**; check authorization using separate admin, non-admin and signed-out sessions. Check timeouts, decoder provenance, safe failures, audit requirements, privacy and reproducibility. Run an end-to-end test in a preview environment before releasing to production.

### Example environment configuration (never commit credentials)

GPU server: `CELLGEMMA_INFERENCE_TOKEN`, `CELLGEMMA_ALLOW_INFERENCE=false`, optionally `CELLGEMMA_MODEL_REVISION=6212145e0131d3744171739ea5232afc6aaa7c76`.

Supabase: `CELLGEMMA_INFERENCE_URL=https://<private-approved-inference-host>/predict`, `CELLGEMMA_INFERENCE_TOKEN`, `CELLGEMMA_RESEARCH_ENABLED=false`.

`GET /health` exposes only non-identifying model availability metadata. Actual `POST /predict` requires a matching Bearer token, validates inputs and enforces a single inference at a time.

## Testing and rollback

- TypeScript: `npx tsx --test tests/cellgemma-research.test.ts`, `npm run lint`, `npm run build`, `npx deno check supabase/functions/cellgemma-research/index.ts`.
- Python: `python -m pytest cellgemma-server/test_main.py -q`. These tests use mock expressions; they do not validate model accuracy.
- Roll back immediately using `CELLGEMMA_RESEARCH_ENABLED=false` and `CELLGEMMA_ALLOW_INFERENCE=false`; revert the feature PR to remove UI/backend code if necessary. No database migration is required.
- The model checkpoint is pinned to an immutable upstream SHA. No model weights or patient data are committed to this repository.

**Operational notes**: The research-only GPU server was validated with real Tahoe and K562 inference on 2026-12-03 using WSL2, CUDA, a CPU-offloaded per-layer embedding and 4-bit NF4 quantization. This does not validate biological or clinical accuracy. Git LFS quota and unrelated GitHub Actions billing remain independent issues.

References: https://deepmind.google/models/gemma/cellgemma/ · https://gemma.ai/models/cellgemma/inference/ · https://huggingface.co/google/cellgemma-e4b

## Low-cost workstation runtime (experimental)

The reference checkpoints (15.46 GB) and the Tahoe/K562 public control data were downloaded to the workstation on 2026-12-03. CUDA and standalone NF4 quantization passed, and public decoder datasets were verified. **End-to-end CellGemma inference has now been verified**: the original Windows BF16-loading attempt failed with OS error 1455, but WSL2 4-bit NF4 with the large Gemma 4 per-layer embedding redirected to CPU produced real predictions for both Tahoe and K562. The service keeps a disabled-by-default gate and was enabled only after these two real model tests passed.

A Windows local service can run on `127.0.0.1:8317` using an isolated Python 3.12 CUDA environment and a 48-byte locally generated credential. An outbound ngrok tunnel (inspection disabled) can provide a temporary HTTPS origin; no incoming firewall rules are required. The URL can change whenever the tunnel restarts, and the PC must remain powered on. No private patient data is accepted by the inference API.

The script `cellgemma-server/start_windows.ps1` supports `-UseWSL` to start the compatible Ubuntu-24.04 WSL2 service using `cellgemma-server/start_wsl.sh`. For WSL2, install the requirements in a separate Linux virtual environment and run `cellgemma-server/verify_real_inference.py` against the two official control experiments. **Do not create** `%LOCALAPPDATA%\MedimindNexus\CellGemma\verified-model.sha` or use `-Activate` unless both genuine predictions succeed and have been reviewed. The file must contain the pinned SHA `6212145e0131d3744171739ea5232afc6aaa7c76`. The bootstrap first writes `CELLGEMMA_RESEARCH_ENABLED=false` to Supabase; it only changes the flag to true after a real CUDA model is preloaded and `/health` confirms it.

The application UI and Supabase function can be deployed without the GPU service. In this case the laboratory clearly reports inference unavailable; neither synthetic responses nor clinical recommendations are produced.

Never commit `inference.token`, `supabase-inference.env`, any model weights, patient data, or local log files. For emergency rollback set `CELLGEMMA_RESEARCH_ENABLED=false` and stop the private tunnel.


## Validation expérimentale réelle — 3 décembre 2026

**État opérationnel : activé, sous réserve que le PC Windows et son tunnel HTTPS restent allumés.** L'interface de recherche est publiée sur Medimind Nexus et la fonction Supabase `cellgemma-research` est active. Le modèle `google/cellgemma-e4b` et les décodeurs publics officiels sont chargés avec le commit immuable `6212145e0131d3744171739ea5232afc6aaa7c76`.

Une première tentative de chargement sous Windows avait échoué avec l'erreur 1455 (pagefile insuffisant). La solution validée utilise Ubuntu-24.04 sous WSL2, PyTorch CUDA 2.11, Transformers 5.24.1, BitsAndBytes NF4, et une table d'embeddings Gemma 4 (PLE) déportée vers le processeur. Le backend conserve les 4 bits quantifiés sur la RTX 3080 et ne transfère vers CUDA que les lignes d'embeddings nécessaires. Avec cette configuration, les 665 blocs officiels se chargent, la consommation mémoire PyTorch après chargement a été mesurée à environ 3,26 Gio, et la consommation globale GPU autour de 4–5 Gio pendant la génération.

Contrôles réellement effectués, **sans réponse simulée** :

- Cellules Tahoe + Panobinostat (SMILES, 0,5 µM) : génération de 64 gènes résiduels et reconstitution de 25 variations d'expression exportables avec `max_new_tokens=128`.
- Cellules K562 + knockdown de `MYC` : génération de 64 gènes résiduels et reconstitution de 25 variations avec `max_new_tokens=128`.
- Tests du modèle réel à travers l'API locale `POST /predict` (HTTP 200) et à travers le tunnel HTTPS ngrok (HTTP 200), avec le jeton serveur et des paramètres publics; 25 gènes et 25 variations testés avec `max_new_tokens=50`.
- Vérification `GET /health` : `gpu_available=true`, `loaded=true`, `enabled=true`.
- Test Python en environnement WSL2 : 9 tests unitaires réussis et deux expériences réelles vérifiées avant activation. La fonction Supabase est déployée en version 11 et les secrets `CELLGEMMA_INFERENCE_URL`, `CELLGEMMA_INFERENCE_TOKEN`, `CELLGEMMA_RESEARCH_ENABLED=true` ont été mis à jour via la CLI.
- Refus de requêtes anonymes (HTTP 401), plafonnement des données expérimentales, rôle administrateur requis côté Supabase et sortie explicitement étiquetée comme `computational_hypothesis`.

**Limites importantes** : Ces contrôles prouvent que l'inférence informatique fonctionne, pas que les prédictions sont biologiquement exactes ou utilisables pour décider d'un traitement. L'application ne transmet aucun dossier patient à ce module. Le parcours complet depuis une session utilisateur administrateur dans le navigateur n'a pas été validé séparément. Le lien ngrok gratuit est éphémère et sa disponibilité dépend du PC, du réseau local et du chargement GPU.

**Maintenance** : le script `cellgemma-server/start_windows.ps1 -UseWSL -Activate -PublishSupabase` relance le service lorsque le PC est disponible et met à jour automatiquement le nouveau domaine ngrok dans Supabase. Il utilise un exécutable Supabase CLI 2.95.2 installé localement dans `%LOCALAPPDATA%\\MedimindNexus\\CellGemma\\bin\\supabase.exe`, non inclus dans Git. Les clés sont conservées hors dépôt. Pour désactiver immédiatement, utiliser `CELLGEMMA_RESEARCH_ENABLED=false`; fermer aussi le tunnel et l'inférence WSL si besoin.

**Référence sécurité scientifique** : toutes les sorties sont des hypothèses in silico et ne doivent jamais être utilisées seules pour diagnostiquer ou recommander une posologie.

## Démarrage automatique sur la station de recherche

Un raccourci utilisateur `Medimind CellGemma Research.lnk` a été créé dans le dossier Windows **Démarrage** : au prochain login de ce PC, il lance `start_windows.ps1 -UseWSL -Activate -PublishSupabase`. Il redémarre le serveur WSL2 et un tunnel HTTPS ngrok (inspection désactivée), valide le chargement CUDA, puis actualise l'URL secrète et le drapeau Supabase. La CLI Supabase officielle, vérifiée en version 2.95.2, est stockée localement sous `%LOCALAPPDATA%\\MedimindNexus\\CellGemma\\bin\\supabase.exe`, jamais dans Git.

Cette disponibilité dépend du PC allumé, du réseau et de l'utilisateur connecté. L'occupation GPU (environ 4–5 Gio pendant l'inférence) est réelle. Pour arrêter le lancement automatique, retirer le raccourci du dossier Démarrage et désactiver `CELLGEMMA_RESEARCH_ENABLED` côté Supabase. L'ouverture du modèle sur une machine différente nécessite un nouveau test de compatibilité et une évaluation scientifique distincte.

## Campagnes de comparaison avec GEO

Dans Recherche → CellGemma → Campagnes et rapports, sélectionner deux essais (deux concentrations sur le même témoin) ou six essais (deux répétitions sur ce témoin et une autre cellule). Un administrateur lance la campagne une fois. Le service du poste GPU exécute la suite si le navigateur se ferme. Quantum Rack Desktop peut commander la même file depuis OS Brain → Laboratoire CellGemma. Le second onglet conserve la simulation individuelle. RDKit y contrôle le SMILES et calcule sa masse molaire, sa surface polaire et ses donneurs et accepteurs de liaisons hydrogène. Les descripteurs et le SMILES canonique figurent dans son export.

Le protocole figé compare le vorinostat sur la lignée humaine A549 aux mesures publiques du National Cancer Institute [GSE116451](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE116451). Les 128 gènes ont été sélectionnés avant l’évaluation selon leur expression dans les témoins et leur correspondance avec la plateforme GPL571. Le rapport contient les six accessions, les mesures à 6 et 24 heures, les empreintes des sources, la version du modèle et du logiciel, les indices des témoins, les paramètres appliqués, les sorties brutes du service et les erreurs. Le décodeur local doit reproduire les variations effectivement rendues par le GPU avant de calculer le score sur tout le panel. La réponse moyenne Tahoe et la persistance à 24 heures de l’effet observé à 6 heures sont deux comparateurs. Ce dernier dispose d’une mesure expérimentale supplémentaire. L’accord de signe et la corrélation de rang comparent des grandeurs d’échelles différentes. Une seule mesure publiée par condition, une exposition que le modèle ne paramètre pas et un recouvrement d’entraînement inconnu limitent les conclusions. Le protocole mesure la concordance dans ce cas précis.

Le moteur impose un calcul à la fois, au plus six essais, une limite temporelle de 1 à 20 minutes et une seule nouvelle tentative après une réponse explicite « GPU occupé ». Arrêter une campagne empêche le démarrage de l’essai suivant. Un calcul GPU déjà lancé peut achever sa génération après l’arrêt ou un délai réseau. Une réponse perdue n’est jamais rejouée automatiquement. La file et les rapports JSON finaux sont enregistrés dans `~/medimind-cellgemma/research-lab` (ou `CELLGEMMA_LAB_DIR` sur un disque persistant). Les interruptions sont archivées au plus tard après l’échéance et le délai de garde. Un identifiant de requête identique reprend le même dossier. L’archive admet jusqu’à 200 campagnes et refuse les suivantes tant que l’opérateur n’a pas archivé la base et choisi un nouveau répertoire. Le lecteur de rapports traite les fichiers dans le navigateur. Les dossiers patients restent hors de ce protocole.

Pour reproduire le panel, lancer `python cellgemma-server/benchmarks/build_reference.py <dossier-cache>`. Les mesures à 24 heures restent hors des entrées du modèle. Lancer les tests de service avec le Python de l’environnement GPU et `-m pytest cellgemma-server -q`. Aucun poids supplémentaire n’est requis sur un poste CellGemma déjà installé.

Ordre de déploiement : copier `cellgemma-server/` avec le sous-répertoire `benchmarks/` sur l’hôte de recherche, démarrer le serveur mis à jour sur le port habituel 8317, vérifier une campagne locale avec le jeton existant, déployer la fonction `cellgemma-research` (JWT et rôle administrateur conservés), puis publier l’interface. La passerelle dérive `/lab` du même hôte HTTPS que `/predict`. Pour tester avant cette bascule, `start_lab_wsl.sh` démarre un service compagnon sur le port loopback 8318 qui appelle le GPU existant sur 8317. La version historique du GPU ne fixe pas la graine : le rapport indique explicitement ce qui a été appliqué. Le nouveau serveur accepte et confirme la graine sans garantir un résultat identique sur deux matériels. Pour revenir en arrière, restaurer la version antérieure des trois composants et conserver le dossier des archives.

## Carnet de recherche continu

Le carnet lit les campagnes terminées et agrège les répétitions techniques par concentration. Il sélectionne les gènes sur les mesures NCI de GSE116451. Il évalue ensuite leur sens dans GSE282762, une étude indépendante à 10 µM avec trois répétitions biologiques par groupe. Les critères sont versionnés dans `benchmarks/discovery-protocol.json`. Le panel compact se régénère avec `python benchmarks/build_replication.py`, qui vérifie les empreintes des trois fichiers GEO. Les tableaux DESeq2 des auteurs donnent la variation et la valeur p ajustée sur le transcriptome. Les signaux opposés, indécis et manquants figurent dans le carnet. Un résultat concordant à 48 h dans la même étude constitue un suivi temporel.

Le moteur examine jusqu’aux 30 séries GEO les plus récentes pour la requête et consulte PubMed pour une piste à la fois. Il qualifie jusqu’à deux séries par passage. L’adaptateur reconnaît les contrastes auteurs au format T24vsUTR24.DESEQ.norm, les groupes A549 témoins et traités explicitement appariés en durée, et au moins trois réplicats biologiques dans chaque bras. Les formats incompatibles gardent un motif de revue. La promotion « retrouvé par deux équipes à 5 µM » nécessite deux séries externes qualifiées, des publications, des institutions et des accessions d’échantillons distinctes, un sens concordant à la concentration de référence et l’absence d’opposition significative. Ces filtres opérationnels autorisent une alerte pour revue. L’antériorité scientifique et la transposition clinique demandent une expertise séparée. Les répétitions de CellGemma ne comptent jamais comme de nouvelles études.

Activer ou suspendre la veille depuis **Carnet de recherche**. Le service recherche les nouvelles campagnes toutes les cinq minutes et interroge les sources publiques une fois par jour, avec reprise au bout d’une heure en cas d’indisponibilité. Un bail SQLite protège les passages concurrents. Le fichier `discovery.sqlite3` dans le répertoire des campagnes conserve les versions distinctes des résultats. Le traitement ne lance aucun calcul GPU. Pour un poste Windows, exécuter `register_research_watch.ps1` depuis la copie installée pour vérifier aussi le carnet à l’ouverture de session puis toutes les heures, même interface fermée. Sur un autre hôte, `python lab_watch.py tick` peut être planifié indépendamment. Une veille mise en pause reste en pause après redémarrage. Le retour arrière consiste à mettre la veille en pause et à désactiver la tâche `MediMindNexus-CellGemma-ResearchWatch`. Les archives restent lisibles.

Sources scientifiques · [GSE116451](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE116451) · [GSE282762](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE282762) · [Venu et al.](https://pubmed.ncbi.nlm.nih.gov/41044756/).
