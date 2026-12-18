# Qualification Laravel G03 — banc jetable

Utiliser la source Coolify 4.4.6 au commit et blob du `source-manifest.json`. Appliquer le patch depuis la racine source, copier `G03AgeBackupQualificationTest.php` dans `tests/Feature/`, puis construire `php.Dockerfile` en image locale de test. Ce Dockerfile ajoute `sockets`, requis par le plugin Pest verrouillé ; aucune dépendance projet ni lockfile n'est modifié.

Installer `composer install --no-interaction --no-scripts --prefer-dist` avec le réseau nécessaire aux paquets publics. Le chemin source doit être sur un système de fichiers Linux pour éviter les lenteurs du montage Windows.

Exécuter ensuite dans cette image, montage source `/work`, workdir `/work`, sans réseau :

```sh
APP_ENV=testing APP_KEY=base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= \
DB_CONNECTION=testing CACHE_DRIVER=array SESSION_DRIVER=array \
QUEUE_CONNECTION=sync BROADCAST_DRIVER=null MAIL_MAILER=array \
vendor/bin/pest --colors=never \
tests/Feature/Jobs/DatabaseBackupJobTest.php \
tests/Feature/BackupRunSafetyTest.php \
tests/Feature/DatabaseBackupPerDatabaseStateTest.php \
tests/Feature/BackupDirectoryPermissionsTest.php \
tests/Unit/DatabaseBackupSecurityTest.php \
tests/Unit/ScheduledDatabaseBackupExecutionTest.php \
tests/Feature/DatabaseBackupUploadValidationTest.php \
tests/Feature/BackupTimeoutSecretRedactionTest.php \
tests/Feature/G03AgeBackupQualificationTest.php
```

Lancer au préalable `php artisan package:discover` avec les mêmes variables synthétiques (ne pas créer de `.env` depuis un environnement réel). La connexion `testing` amont est SQLite en mémoire ; ne pas utiliser le trait `HandlesTestDatabase` ni une URL PostgreSQL de production.

Résultat retenu le 23 octobre : 168 PASS, 475 assertions (144 fournisseur +24 G03), exit0. Sur c84 les tests du vrai handle ont d'abord exposé les deux bypass ; après correction le groupe `g03-scope-regression` passe. Les doubles sont limités aux processus SSH et au disque S3 ; le job et ses helpers ne sont pas remplacés. La sérialisation et la queue sync sont exercées ; aucun worker Redis/Horizon ni SSH LIVE n'est couvert. Les tests timeout/interruption dans cette suite injectent des codes de transport ; les essais physiques SIGTERM/SIGKILL sont une preuve séparée du pipeline réel.

Les preuves cryptographiques, restaurations, modes POSIX, crashs et archives de contrôle sont détaillés dans le bilan canonique #157. Aucun test de cette suite ne contacte un fournisseur, n'active un schedule, ne modifie Coolify ou R2, et aucun artefact de récupération privé n'est à committer.

Le script automatique copie la source publique depuis un montage hôte en lecture seule vers un volume Docker jetable unique. Seule cette copie est attribuée à l'UID/GID de test non privilégié 65534:65534 ; Composer et Pest y écrivent, sans dépendre du mapping d'identité entre runner et daemon. Aucune permission hôte n'est élargie. Le conteneur d'initialisation et celui des tests sont sans réseau ; seul Composer télécharge les paquets publics. Les trois conteneurs, le volume et l'image de test ont des identifiants propres au run et sont nettoyés, y compris après un timeout du client Docker. Un échec de nettoyage du volume fait échouer la qualification.

Exécution automatisée : `MEDIAPILOT_G03_INTEGRATION_TESTS=1 node ops/g03/coolify-v4.4.6/qualification/run.mjs` depuis Linux/WSL avec Docker, curl, tar et git. `pnpm verify:integration` lance ce même script. Il vérifie le SHA256 de l'archive publique et le blob fournisseur avant application du patch, utilise des chemins/images jetables uniques, puis retire son image de test et son répertoire temporaire. Les installations Composer ont accès aux paquets publics ; les tests eux-mêmes s'exécutent sans réseau. L'extension sockets n'est ajoutée qu'à l'image de test pour satisfaire le lockfile Pest amont.
