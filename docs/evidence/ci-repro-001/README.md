# CI-REPRO-001 — preuve de portabilité FFmpeg/x264

Ce corpus durable et rejouable conserve la décision de diagnostic du cas de reproductibilité.
Le contrôle initial FFmpeg `-cpuflags mmx2` a restauré l'autorité S9-001 sur
deux profils CPU GitHub-hosted, mais le exécution de comparaison (`fixture-run-b`) a reproduit
une divergence inter-runner : le segment mouvement `5e1801…` et son master
`406473…` étaient stables dans ce run, mais distincts des autorités publiées.

Le renderer fixe désormais aussi x264 avec `-x264opts asm=1007`. Le masque
publié limite x264 à `MMX2 SSE2 SSSE3 SSE4.2 AVX`, en complément de
`-cpuflags mmx2` pour FFmpeg. Le contrôle est présent dans les trois chemins
de segment (`STATIC`, `SLOW_ZOOM_IN`, `TEMPLATE_ONLY`) et le replay S9-EXIT
retrouve exactement les octets historiques, sans modifier les contrats runtime
ni les preuves S9.

`diagnostic-summary.v1.json` est volontairement borné et assaini : il ne
contient ni secrets, ni chemins temporaires, ni dump complet de CPU, ni URL
d'artefact éphémère. `SHA256SUMS` verrouille les octets du corpus.

Les références d’exécution et de révision sont des identifiants de fixture publics. La qualification de cette copie requiert une nouvelle CI.
