# Adaptateur G03 pour Coolify 4.4.6

Ce dossier est un artefact de source et de qualification. **Aucun déploiement** de MediaPilot Factory ne modifie Coolify : il faudra construire une image Coolify custom depuis le commit exact, appliquer le patch, exécuter les tests amont et déployer cette image sous un GO distinct.

## Frontière cryptographique

Le producteur ne reçoit que `MEDIAPILOT_G03_AGE_RECIPIENT`. La clé privée de récupération est absente du serveur Coolify, de R2, de CI et de GitHub. Le job vérifie séparément les codes de `pg_dump` et `age`, l'en-tête, la taille et la synchronisation du fichier avant le renommage final. Sans clé privée, un producteur ne peut pas prouver l'authentification AEAD complète d'un ciphertext age : cette preuve est effectuée au poste isolé de restauration, avant tout `pg_restore`.

Le mode protégé n'est actif que si `MEDIAPILOT_G03_BACKUP_ENFORCEMENT=required`. Il exige ensuite l'UUID exact du schedule, la base exacte `mediapilot_factory`, un dump PostgreSQL non `dump_all`, un destinataire age X25519 et une image helper référencée par `@sha256:`. Une incohérence échoue avant création ou transfert d'un dump clair. Le garde s'exécute avant la sélection du moteur : un schedule cible devenu MySQL/MariaDB est refusé. Un dump global PostgreSQL lancé par un autre schedule de la même ressource (type morphique + ID) est refusé, même si le sélecteur a été normalisé à `all`; si l'UUID configuré ne peut être résolu, ce dump global est également refusé. Les sauvegardes spécifiques des autres bases et les dumps globaux de ressources distinctes gardent le comportement Coolify amont.

## Build et qualification futurs — sous GO séparé

1. Obtenir la source Coolify au commit `f55efc859dfcbbf79274c4907b3df89f9767c11d` et vérifier que `app/Jobs/DatabaseBackupJob.php` a le blob Git `99e691af866e58045eaa0ea73f76ef13a5e9ada5`.
2. Appliquer `DatabaseBackupJob.php.patch` et exécuter la suite PHP/Coolify amont, avec cas synthétiques de succès, échec `pg_dump`, échec age, disque plein, timeout, collision, crash et upload S3 en échec.
3. Construire `age-helper/Dockerfile` pour `linux/amd64`. Le build vérifie age 1.3.2 et le SHA-256 officiel de son archive. Publier dans un registre privé, relever le digest final et configurer uniquement ce digest dans `MEDIAPILOT_G03_AGE_HELPER_IMAGE`.
4. Créer une identité age hors du producteur selon la procédure de clés approuvée. Ne jamais générer ni copier une clé privée de production dans ce dépôt ou sur Coolify. Configurer seulement la clé publique.
5. Sur un schedule de qualification non production, valider qu'un `.part` n'est jamais transféré, qu'un `.dmp.age` n'apparaît qu'après succès des deux processus, et que l'upload utilise la mécanique S3/R2 native de Coolify.
6. Tester le readback R2 et la restauration isolée décrite ci-dessous. Ne pas désactiver les sauvegardes actuelles tant que la nouvelle chaîne n'est pas qualifiée et explicitement autorisée.

Un crash peut laisser un `.part` mode 0600 dans le dossier mode 0700. Le nom d'exécution suivant est unique et ne l'écrase pas. La collecte ou suppression future de ces partiels exige un inventaire et un GO séparés; ce patch n'efface aucune ancienne archive et n'ajoute aucun fallback clair.

## Restauration isolée obligatoire

Télécharger l'objet dans un hôte isolé autorisé et conserver son digest/sa taille. Déchiffrer vers un nouveau fichier partiel avec `umask 077`, en capturant séparément le code de `age --decrypt`. Un succès de déchiffrement vérifie l'AEAD et la complétude du flux age. Exécuter ensuite `pg_restore --list` sur le dump CUSTOM; un code non nul interdit la reprise. Comparer les métadonnées attendues, puis seulement sous autorisation restaurer dans un PostgreSQL jetable et rapprocher tous les reçus G03 postérieurs au snapshot. L'absence ou l'incomplétude des reçus interdit la reprise.

L'import direct Coolify d'un `.age` n'est pas compatible et ne doit pas être utilisé.

## Rollback futur

Le rollback logiciel consiste à retirer l'image Coolify custom et les variables G03 après constat d'échec, sans modifier ni supprimer les archives. Il ne faut pas basculer aveuglément vers un nouveau dump clair : conserver les sauvegardes actuelles actives jusqu'à qualification, puis décider sous GO séparé si l'incident impose de suspendre le schedule protégé, corriger l'image ou revenir temporairement à la chaîne antérieure. Aucun rollback ne désactive silencieusement les preuves ou la rétention.

Statuts maintenus : `G03_BACKUPS_EVIDENCE_REQUIRED`, `PRODUCTION_NOT_ACTIVATED`, `S11_NON_CLOTURABLE`.

## Qualification ciblée du 22 octobre — hors production

Le fichier amont exact (blob Git `99e691af866e58045eaa0ea73f76ef13a5e9ada5`) a reçu ce patch dans un répertoire de test isolé. Vérification `php -l` sous PHP 8.4 : PASS. Six scénarios de la **commande PHP réellement générée**, avec faux exécutables Docker/pg_dump/age et sans données réelles : succès avec mode 0600, erreur pg_dump, erreur age, en-tête invalide, sortie vide et collision de destination. La collision a d'abord reproduit un faux SUCCESS de `mv --no-clobber` (code 0 malgré ancien fichier intact), puis après ajout du test `test ! -e {$partial}`, le processus échoue si `.part` est encore présent. Les partiels chiffrés restent hors du chemin de transfert.

Ces essais sont des simulations du **contrat du shell généré**, non des tests PHPUnit du moteur Coolify entier, du moteur age réel, des pertes réseau ou des restaurations réelles. La qualification de l'image complète et des scénarios fournisseurs reste un gate avant fusion.

**Protection additionnelle du chemin d'échec :** le `catch` natif du job Coolify appelle `deleteBackupsLocally()` sur le chemin final. En cas de collision, ce chemin peut désigner une archive préexistante créée par une autre exécution. Le patch G03 neutralise ce nettoyage uniquement lorsque le chiffrement obligatoire de `mediapilot_factory` est activé. Il préserve le fichier final et laisse tout partiel chiffré à traiter par une opération contrôlée ultérieure. Cette protection a été revue sur le vrai code amont, et la syntaxe PHP a été revérifiée ; la suite PHPUnit fournisseur complète reste distincte et non déclarée PASS.

## Qualification intégrée du 23 octobre — hors production

Sur la source exacte ci-dessus, PHP 8.4.23, Laravel 12.69.3 et Pest 4.7.8 installés depuis le `composer.lock` fournisseur inchangé : **144 tests fournisseur pertinents + 24 cas G03 = 168 PASS, 475 assertions**. Les deux contournements reproduits par le vrai `handle()` sur c84 (moteur MySQL de la cible et dump global via un autre schedule de la même ressource) sont corrigés dans ce patch. Le nettoyage des dumps natifs MySQL homonymes en échec est également préservé ; son absence a été reproduite avant correction. Les cas MySQL homonyme hors cible, PostgreSQL spécifique hors cible et dump global d'une ressource distincte restent natifs. Les nouveaux tests sont conservés dans `qualification/G03AgeBackupQualificationTest.php` et le mode d'exécution dans `qualification/README.md`.

Ces tests utilisent les vrais modèles, migrations SQLite, helpers, notifications et sérialisation/sync queue Laravel, avec `Process::fake` uniquement à la frontière SSH et un disque local à la frontière S3. Le succès local avec avertissement S3, `s3_uploaded=false` et conservation du fichier est vérifié ; il ne prouve aucune copie R2. La suite fournisseur complète tous composants, Horizon/Redis et le transport SSH LIVE ne sont pas déclarés PASS.

Sur un banc WSL Linux séparé et PostgreSQL 18.4 sans réseau/ports : la commande exacte du job, invoquée après bootstrap Laravel, a exécuté un vrai `pg_dump CUSTOM → helper age 1.3.2 épinglé → .dmp.age → déchiffrement → pg_restore`. **100002 lignes restaurées**, valeurs Unicode/binaires et contenu vérifiés, fichier 0600, dossier privé 0700, aucun dump clair persistant. Échec réel du producteur, destinataire invalide, digest helper absent, SIGTERM et SIGKILL : pas de final ; les archives existantes restent intactes. La limite de fichier de 1024 octets est un essai contrôlé ; un essai supplémentaire sur un tmpfs privé de 64 Kio démontre un véritable ENOSPC, code pipeline 73, sans fichier final et avec partiel 0600. Les scénarios isolés déjà acquis le 22/10 restent conservés sans être rejoués.

La clé privée synthétique reste uniquement sur le banc isolé de restauration. Le digest helper local de qualification n'est pas une image déployable approuvée. L'image finale, son registre privé/digest, la chaîne de clés de production, le transport réel et le readback/restauration indépendant R2 doivent être qualifiés avant activation sous GO distinct.

La qualification Laravel est exécutée automatiquement par `pnpm verify:integration`, via `qualification/run.mjs`, avant la qualification G03 age/reçus existante. Elle utilise une archive publique épinglée et une image PHP de test avec sockets ; elle n'a besoin d'aucun secret ni service de production. Aucune dépendance applicative ni migration n'a été ajoutée.

L'image Coolify complète a aussi été construite depuis le Dockerfile amont inchangé, puis le job embarqué a été vérifié par hash (`694ebcb43a03fdafb2e6f695b2ad6fedaf02948fed00557c0280c629f61b4a8a`). Sur un réseau Docker interne jetable, le parcours sérialisation → queue Laravel sync → Process natif → vrai SSH → Docker/PostgreSQL → age a produit un SUCCESS unique, un fichier 0600 et un dossier 0700. Le déchiffrement et pg_restore dans une autre base de test ont conservé trois lignes UTF-8/binaires/NULL. Le test utilise SQLite en mémoire pour Coolify, CLI UID0 et vendor DEV monté en lecture seule pour les factories ; il ne qualifie pas Horizon/Redis, un hôte de production ou R2. Les conteneurs, le réseau et les clés SSH synthétiques de ce banc ont été retirés. Ces preuves complètent les tests SSH simulé sans les remplacer par une affirmation LIVE.
