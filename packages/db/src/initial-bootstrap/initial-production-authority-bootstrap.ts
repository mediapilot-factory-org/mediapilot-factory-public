import { createHash, randomUUID } from "node:crypto";

import { canonicalizeJsonValue } from "@mediapilot/application";
import {
  createStrategyVersionDraftV1,
  createTemplateVersionAuthorityDraftV1,
  createTemplateVersionV1,
  publishStrategyVersionV1,
  publishTemplateVersionAuthorityV1,
  type CreateTemplateVersionV1Input,
  type StrategyContentV1,
  type StrategyVersionV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

import { PostgresCurrentAuthorityRepository } from "../authority/postgres-current-authority.repository.js";
import { PostgresStrategyVersionRepository } from "../authority/postgres-strategy-version.repository.js";
import { PostgresTemplateVersionAuthorityRepository } from "../authority/postgres-template-version-authority.repository.js";

const bootstrapLockName =
  "mediapilot_factory_initial_production_authority_bootstrap_v1";
const bootstrapActorId =
  "mediapilot.initial-production-authority-bootstrap.v1";
const bootstrapAction = "INITIAL_PRODUCTION_AUTHORITY_BOOTSTRAPPED";
const sha256Pattern = /^[0-9a-f]{64}$/u;

// This identifier is a migration name, never a credential or token.
// Keep it distinct from its SHA-256 checksum in the two immutable ledgers.
// The public development snapshot pins its own anonymized migration bytes.
const oauthTokenMigrationName = "0042_platform_connections_oauth_tokens";
const editorialBrowserMigrationName = "0054_editorial_browser_auth";
const auditExpiryMigration = "0059_youtube_oauth_audit_expiry";
const cockpitSessionMigration = "0060_cockpit_browser_auth";
const requiredMigrationChecksums: Readonly<Record<string, string>> = Object.freeze({
  "0001_identity": "c66f1b60ee907637406a04d4ef4a4bf69aa16d8c897e7d1b4ae1f6d6a27ee344",
  "0002_story": "44b7cc1d30ef0c10604edc4cfa466fea9e89b992c4c465c87498aa4deeab637b",
  "0003_workflow": "688a06282eb2e31966511f910d57c937a677e2f302f8dd444efc121606ac38ab",
  "0004_audit_costs": "e75509984c317892da5cfcee25029b0843fe1b99ca8c9ad8a6fe9f1dd53640b6",
  "0005_outbox": "dd9a1ebeb02c4765f5abc8e1d0b5a72b389f61d1b1aeaf9d074c982315b16ebc",
  "0006_business_dlq": "aacb3eaa4c503b9e124c77ee20e221bb255c9a1e8f8b3980bdc40abeac7e8700",
  "0007_job_recovery": "640f7a68660b53640be09415fefe2e64679c65f56d136ab39a7932a3dfb24b2e",
  "0008_prompts": "7ff3812593632b95a7ac854bebc1f166699c36602c4112c78fb7dbb08076f025",
  "0009_story_context": "3ac789ba3752905f520429f0dad3c2e9fb411668c202da9c4f8acbdd746d241d",
  "0010_script_versions": "34353bbc53ab92590fee2dc806ff7cbb831669907bbda6ac3dce880090fb87fb",
  "0011_provider_runs_costs": "e47667ab7a1d64dce0cbdda6ea0d9538b7708e4b73eb0986375e3d3718b21e17",
  "0012_audio_master_artifacts": "4abfee22740b90bf4515f5ae7669255db4ccd23412654218381c58fc319b8155",
  "0013_narrative_timing": "c18f95e329e4d2e6533963c7c01b411055bcd91fa202c393402c1ad8839a886d",
  "0014_audio_quality_assessments": "f74a3c30ef113918b31c9345ac1503180a3bbaeef2b2ca5ada3f7c9bc4286a54",
  "0015_tts_cost_ledger_quota": "be2dc7416ad7fc920fbc9c27e4f8df9bfc50951eaf69307ab7225900fc722be0",
  "0016_asset_usage_ledger": "ecc5686c8bb74c839f46037896cfa9334806b846c1f654e50a499f1bf9703556",
  "0017_asset_retention_gc": "f850edeeaba30bc9a650188656c0b8e1fac8c9d3b37d7527472ecb0fbe92d770",
  "0018_render_plan_freeze": "237bba7c2d7a66ddb25ce7fc1c9e15997cf351046fc9b33626dec0ae098cadbf",
  "0019_authority_versions": "a531322e6adc01cdea3d6f393402f3d636971d5e49b5a330a7f1d6356cc29616",
  "0020_story_authority_freeze": "b7e09526f862eba45e4ab13f63db932327f105c3810baeecf1bb01819beb67d1",
  "0021_story_approved_kickoff": "a094c0ba2b4d3327a4d9ced4c6e0a8784ef8abed1fa5b9cd2bed3709694132c0",
  "0022_production_bootstrap": "f4f1db0d83d702f0eb65655fd686e5ab8a5f9380dddc51588830af80695bd5dc",
  "0023_voice_asset_runtime": "6721bdde00e4e811a938714b6acd0412035e2ea53c805d7f647197fccf6292e4",
  "0024_qc_thumbnail_production_review": "c5136276f60668da1a4fcc9eb7aff519456f1742302da3f286700fdcf66f169b",
  "0025_runtime_hardening": "c0dd3e9d53e42e08f2dd4d3e70e10a5f511b057ab9eb93171964ec9df61723a4",
  "0026_reconciled_voice_replay": "6c6f7c5cda8ea2188610884d3498bb4fe6e725e54a3686e19da393818d851cad",
  "0027_partial_tts_reconciliation": "7467c55dce9f67c6c76372dbbcfea3b75e29817dd338ad2f37ac72c30adb5fd0",
  "0028_bounded_second_voice_recovery": "c65dd012019bd31541b42f46192f47e24993b19281c0fc649f3fe1cb8675f631",
  "0029_audio_quality_silence_bounds": "a7420d42a4c3d388f38d7f62c1fc1bc108f52e46d69625ba9611d54cf35951e4",
  "0030_bounded_fourth_voice_recovery": "61a06288392dc04d2188dc767a47b4e2feb54e5485997ff5d68ed12c71c4e321",
  "0031_render_variety_recovery": "c22426c5ed5a91831772ff091cbd2176126dc84daa5ab7aa4147dd954d4b307c",
  "0032_render_video_recovery": "8c12cf987dec73dfa81a43e1c75f81ba53b2f2d01edb4e1684cd2bb0ae2e95a2",
  "0033_render_video_continuation": "bb95a7ce169cf968e637e1159646a43363261e11dfcc7d3233cb02e4599876b4",
  "0034_render_video_subtitle_continuation": "e61a67b2f6ba08df4a2a9d5ba2e5c07362b8e125ba6c8423087b825ad6cc66c9",
  "0035_s10bis019_final_manual_retry_budget": "c1b479354aa605683934bc43c32922f4b5351342de10dd4e0b4d3c1d9f784359",
  "0036_s10bis019_warning_acceptance_retry_budget": "f72f673c723de18e9f4cca27d99d07fa487a28c2ebf129e7de991a14749668a2",
  "0037_s10bis019_subtitle_timeout_retry_budget": "51053d58a5c066662c5134e6ab9dd49bb7a1c0f1d4368c4acb11dcb542b73c3b",
  "0038_s10bis019_subtitle_stderr_retry_budget": "4d69d3071ab24c72502f60a654a1051f46e0d2226ee15fa7605e2d5a7629d1cf",
  "0039_s10bis019_subtitle_fontselect_retry_budget": "32019bee72235b8c541ee09b832a38b62a51465db1d4988db243f1f20370d101",
  "0040_template_only_rights_evidence": "4e3472ecdf2ada77d28758c5e456c27a5b5bea8e64127589e94c6d5afd68cc2c",
  "0041_s10bis019_quality_retry_after_rights_schema": "4e416474181197448fc1714d8b5118cbc7d675e9fcc6440a635cffdebcafcbdf",
  [oauthTokenMigrationName]: "6248457dd1827bb4bce209e6894ce0a46ec6aa353e9feefcd825d405931a1156",
  "0043_youtube_channel_verification": "3c2f5e2a7afdf178ea1c7547b2b0ae14a45ab411cb8db5ef9583dc040003cd58",
  "0044_youtube_resumable_upload_sessions": "2592e6efdc38b1b685f6c4b61cf1dc7e9601b8edeca18967e0f7cfd015f0a581",
  "0045_publication_attempts": "7e5a1d2cd6476e746e684c566202f268179479df1adc0ff6936d5e3d8e97c63d",
  "0046_youtube_video_details": "0d786c4949e0688debc4493067604acac98107e409a1519a43a69cfb579e2eaf",
  "0047_youtube_analytics": "06e8baa67343b4e8684240bb779e261bf6b587e06d7613c5cf8823588c0d140b",
  "0048_youtube_quota": "26fc27da6416947619b4eaf68011bbecef3fcd7693dc17a6c6ab4204c64f2ff4",
  "0049_youtube_authorized_data_erasure": "df58a618aa351500ae7d491032bb3c9bfcce2a4fab4f663de22f4297987110fb",
  "0050_youtube_approved_upload_v2": "a85ff49e180024b524af2f727ef93f9cb7a058444ee261ae0e6d3c0622c9d818",
  "0051_google_readiness_budget": "3f2a068e0bde0be47f94deb5f21cccf4c3c64846dd2c5af80105f969ffd66415",
  "0052_editorial_dossiers": "433937eaa273a4782435d964e07e3e3fa86b25bd870c2f127dd4fb8f0c2b2ce4",
  "0053_editorial_review_decisions": "062ba0925313b0a54fd310ffbccf8de27c84aaafe2ff8798fb5869506fcd712e",
  [editorialBrowserMigrationName]: "cb129194f1f0d47d9421a3e503bf8dff11dbbe5e6862be13ac4ccd8138961fb7",
  "0055_explicit_production_start": "d3fc91d435596021d015ac17c2addb976f984a5fe63a7761e913e8ac7dce71c2",
  "0056_thumbnail_profile_versions": "dc4ceac10b9738e8c2ae2c43d0f7dffda1153dc94a51cba8c56330f2c85ff941",
  "0057_production_start_successors": "261f5f1a4728025330247042e5fd52b6fc6e390f404946ba14f409be31dad2f3",
  "0058_editorial_dossier_revisions": "a4a4c07d9f11480434e4cb98c64aff239f8208f8d7b5fd191a036ea2bded7960",
  [auditExpiryMigration]: "6ef02042b74a3802059735e78bfe38fea2c61c7a98b9f623516ac039ba1b2a76",
  [cockpitSessionMigration]: "93065b50b2f9727ce1f0d8b566003a870108b5ac94686696031da5d9a459fb4b",
  "0061_channel_provisioning_drafts": "3751d0d7bfdaa1f0d07d89836c6ef3004118a31faa88954b21e7cba1e98147f7",
  "0063_channel_private_test_receipts": "a0c8d3f943501ca3b39ddc8af9e99ed5f385d1ce742c3539a2a60cbb94209ed3",
  "0063z_piper_internal_voice_receipts": "6699846dfffb38b7b661a9f660c064eff0b963eec17627efc343090d233acc42",
  "0068_supertonic_f1_voice_receipts": "ef6dcc291e3e842b9e1832232a7a6098f4484f5fd1e5ffd864f867021a874c3e",
  "0069_specialist_workflow_scope": "1d1804ce81406654737394c8904d423deb49119707843e693f8bbe56f29ad65d",
  "0074_academy_codex_verified_admission": "59355ebb845a1e007aae59b909e0f96d6eed2bae3ca307674d9bcf7783819838",
  "0075_academy_official_exam_admission": "589770603808cda568c0b2028af1010e1e917f3480cda6c9ca73f7e2d5d63ba6",
  "0076_academy_vps_attestation_provider": "8b4d13f77ffde11d525e6958b91c0eac10faacd53e2910ea7a5b1988f9379d89",
  "0077_academy_audiovisual_exam_admission": "c99bdfa6b72e5596c5447549bc0e1eb158674c240ac780f4cee1ae842efc6103",
  "0078_academy_collective_exam_admission": "a7c246e04dd2a71e9e75c45d7401c2c063a7a3569cd48b6f812fb19d93bab07d",
  "0079_academy_isolated_business_demo": "ccad58dfa1e08c5bcecd4789adc2fc52b2b392d78a5998dc8758bb075decbfd8",
});

// The migration runner hashes the checked-out bytes. Both exact Git/LF and
// Windows/CRLF representations are published by the supported environments.
const canonicalLfMigrationChecksums: Readonly<Record<string, string>> = Object.freeze({
  "0001_identity": "4b19c89a979baad19785b2f386bffb76fc1d7fb966666c02334eb4d625376583",
  "0002_story": "8b0be09338f499db4ef18d13ec0d55be42c4f9038ee704f030bb6a9f6b992d2c",
  "0003_workflow": "71ad58c34607bc3b37c14720a92422c4c39292fe9a7f995200ac5437d2d76670",
  "0004_audit_costs": "571941e01720e23930230431bfbe3ab14e723cbfcd292854b2d1cbc34f33e9c5",
  "0005_outbox": "5cc36222e7abd7d2068caf5c79dcc6fdc647f7649fc2802bfb2796395227607f",
  "0006_business_dlq": "8cbd03920be94acc8ba3c71172afbe4fd6b1d2da9c2b9485dd7da16b4cb31a7d",
  "0007_job_recovery": "d45f57a716587bd9040fbc55b62790c26892b958f68e9e0bfdef9118a83b0701",
  "0008_prompts": "c330421fdb457611ba3022b143f5bad2218bce8b6665344656710581d41dd512",
  "0009_story_context": "3687c345fece915005392578550b537fa92b8dace5f1e93638530a07c6765073",
  "0010_script_versions": "5fc98181058da90a16a2f352e1b79295458318de17de6744d4932091ba4cab4c",
  "0011_provider_runs_costs": "abe308000869a9885827ead0383fe41e964ffbe3b3e6e9fd01ac40c0a90364de",
  "0012_audio_master_artifacts": "a47b363b415f6db60572741b0777400b691a51bcc55fcdc73277d7651c4c80ac",
  "0013_narrative_timing": "fd7f46fe5a77067ba4278980631c3a26e779fe69849b462eb858bf787e352053",
  "0014_audio_quality_assessments": "f6d66a431f8e6d8b8a308bc1d991a016eacc926bdb875ed950e14d26babac580",
  "0015_tts_cost_ledger_quota": "cdabe31b89e4457b4c159dd07381bfd13511a74085e2f798a2782cdf347c7c00",
  "0016_asset_usage_ledger": "3c55ce0f5f71fdd87ce3002a5e9d8883025b64614ac4679f7bf2a918a4361200",
  "0017_asset_retention_gc": "4721441905f90cbaca2bbb9543c1db0981908470e241284348d2ea69b0bbf4ba",
  "0018_render_plan_freeze": "7e1e4b9c7c74ad132e450d2668eee0b06c5969866ed396b27f0e01b8d4e79f95",
  "0019_authority_versions": "65d7d40959f6b05612c74a0ee7b6808e2adb85cc7d051a326f54ed2ba6108257",
  "0020_story_authority_freeze": "40b25c7b6132a7327ba95a9c03b978ac005311b3fbe9fc8d27e5148297f33df0",
  "0021_story_approved_kickoff": "cb7d0f7edee134256ec76f26e2d26ceb6260002d112fc6a52b6eee6382d50b9a",
  "0022_production_bootstrap": "43ff8438f9be5168f7071972ffd8764f8a531aaa43f8d5ceaac26f033ffe6e68",
  "0023_voice_asset_runtime": "1208f8940584798318814f643ffc376c62805893fe7f79268abfcba8ebdc23cc",
  "0024_qc_thumbnail_production_review": "d738f4962e539b92f13a381b0355aafa3c0eb4b947bfd47bf6e7434bcbe91fac",
  "0025_runtime_hardening": "fcac58e57a3fba33141ddf85038af448822dafda78c842f0a08724c66ef384b3",
  "0026_reconciled_voice_replay": "2e7ef22176f7311f1c24410cd21007fe20061d8bde32603748e92ed174d9784d",
  "0027_partial_tts_reconciliation": "7dbf2ddee47173b63d0c98912b02e89aa5a82e38420ab398bfef5d09259df2ae",
  "0028_bounded_second_voice_recovery": "7678dabe4af3d13d223e5d135e4cb671cd006f152f5ed21168262e333c2413f7",
  "0029_audio_quality_silence_bounds": "329537f9cd59c5662f744aaafaa95b63be957b95bd1e41fbde2ae62532f761e8",
  "0030_bounded_fourth_voice_recovery": "bcb91c03dd3dff8ffd7cda836105b354925fe7fb9df63b93027ef379307d8e4e",
  "0031_render_variety_recovery": "b74e5d7532dbc3d7e196acf94fa977485f355d9067b592e0b29fe1704b32868c",
  "0032_render_video_recovery": "203ca83fc9cde83991d0ebc3d3535b7f87f088784cc4c0ad494f92b410076eb4",
  "0033_render_video_continuation": "fa7877c54f61754b8995d85ebf84e61c22a1ceff58b763e72f356a3b332ca761",
  "0034_render_video_subtitle_continuation": "5d873cb88c7db74ff6760f48124e34d50c8581d66299462e7b5997a9528558e3",
  "0035_s10bis019_final_manual_retry_budget": "24bff57a631082bacc632f9f678810be02e3f9e0ec4f0eaccb85bc1c4c6c3598",
  "0036_s10bis019_warning_acceptance_retry_budget": "41b4ff267a51ceb3c5f8753b20f98c24e1738be08aef143ce70f921241936978",
  "0037_s10bis019_subtitle_timeout_retry_budget": "37b8577652f4c4f006f427e2e4c1b14176312ae2489dfcda2deb6a94f9a5715c",
  "0038_s10bis019_subtitle_stderr_retry_budget": "f2a1b70945eebab37c14312aab01388aa73748451679a1318e978d50fe4925f2",
  "0039_s10bis019_subtitle_fontselect_retry_budget": "c36dd8cb8fcdb059370ff0b6c52ff7358f2f98a22f6e8b07f09baa3e79b7f365",
  "0040_template_only_rights_evidence": "57c0a1c254c260a2298e5f2afaf89fc3710bd2bb1915c02dc6f4e61437e8488c",
  "0041_s10bis019_quality_retry_after_rights_schema": "131cc00c80ff2cde81f2a0e76c95b25a57351a222ae8bbc1ed8e512870ee82ef",
  [oauthTokenMigrationName]: "984be551e57d4d5af1870926496856ce2a460249caefd86f78ed1b87da9d3f45",
  "0043_youtube_channel_verification": "200ccffac79a6f400b307327151de6b3c5f71e17e1c494be209ca9224bba95f5",
  "0044_youtube_resumable_upload_sessions": "2592e6efdc38b1b685f6c4b61cf1dc7e9601b8edeca18967e0f7cfd015f0a581",
  "0045_publication_attempts": "7e5a1d2cd6476e746e684c566202f268179479df1adc0ff6936d5e3d8e97c63d",
  "0046_youtube_video_details": "0532b520dddb3322731faf611ff7dc668172c355df41b4954ebb4783b9f1c613",
  "0047_youtube_analytics": "d06c33316509736f7010a7b17e41994f901347854acfadbf0aa0d00b55f96c90",
  "0048_youtube_quota": "1db452b300da0040a830fc9fb58604016f38f2ca59788eb305bfd4ad668785e1",
  "0049_youtube_authorized_data_erasure": "7141c205836893025e3cc4312e967ecd2ba69ba1380281fbdd1e3542eb73c11a",
  "0050_youtube_approved_upload_v2": "766fc666960236bcb44672e892267ba8dd00b34a4f29587b20199f9dc20c3c41",
  "0051_google_readiness_budget": "3f2a068e0bde0be47f94deb5f21cccf4c3c64846dd2c5af80105f969ffd66415",
  "0052_editorial_dossiers": "465899acd17e558d33c31e799a874e7b04f17ba280e005a4aa87f3880f7a30ce",
  "0053_editorial_review_decisions": "e50169df7e8fa408409e0c858402a6dc9b0657a9d13ca3cc494a63ea6798efc9",
  [editorialBrowserMigrationName]: "1696c1596d56358cd038e2d9811bc184dff0f7cd3330d6f6ceb8aeaf68338380",
  "0055_explicit_production_start": "966c0fa2e096f2b83396db9d33c74aab3f39be86bcc00cb44f9cb0c729ab8d31",
  "0056_thumbnail_profile_versions": "4f019c5a7bac6b80bbce150d7c2cb8001e2d1dc7211c9eaa4f32f1d8e0ff9e06",
  "0057_production_start_successors": "e872921e2bc474ab03112db43d4f7820b863f36ecd1471c162d2d2074702fa08",
  "0058_editorial_dossier_revisions": "520690194d695d8788355d399ce03c6a12ef39c52d243bd657dfd9fdf795255c",
  [auditExpiryMigration]: "e8d62442a622a881778895023b6512b765b897efbc23dd12db6c1998d7875509",
  [cockpitSessionMigration]: "8d6d6abbe71fe0b48377cf7523cc223493d6af94dccb654cdbc4b5ccdc646088",
  "0061_channel_provisioning_drafts": "542a48fcc03d76596ca639d2dee3dfc112cd4bf5681223f53b7e90fd2118f34f",
  "0063_channel_private_test_receipts": "08ae3240927a44bf2f07fe03685513c9ae766523a195beafaac0937341ea45e3",
  "0063z_piper_internal_voice_receipts": "323ef53789fb929d91e74c15b810aa2d882c9bae6617f1df97ecbedafaeb627e",
  "0068_supertonic_f1_voice_receipts": "535cf10d1ac99aefeefd9eda6828a643e73172616039f8699d287239290557b8",
  "0069_specialist_workflow_scope": "f3d3e2ddfb6889b5be98771b6776bb3e59abd8676b00b6523e035f370956dd79",
  "0074_academy_codex_verified_admission": "ce3d72f2cf849e49b12e8d1f89b22c8c49425cd0a3d51fd1a50c30d20c919a36",
  "0075_academy_official_exam_admission": "589770603808cda568c0b2028af1010e1e917f3480cda6c9ca73f7e2d5d63ba6",
  "0076_academy_vps_attestation_provider": "8b4d13f77ffde11d525e6958b91c0eac10faacd53e2910ea7a5b1988f9379d89",
  "0077_academy_audiovisual_exam_admission": "c99bdfa6b72e5596c5447549bc0e1eb158674c240ac780f4cee1ae842efc6103",
  "0078_academy_collective_exam_admission": "a7c246e04dd2a71e9e75c45d7401c2c063a7a3569cd48b6f812fb19d93bab07d",
  "0079_academy_isolated_business_demo": "ccad58dfa1e08c5bcecd4789adc2fc52b2b392d78a5998dc8758bb075decbfd8",
});

const bootstrapTableCounts: Readonly<Record<string, number>> = Object.freeze({
  api_credentials: 1,
  audit_logs: 1,
  channel_profiles: 1,
  strategy_versions: 1,
  template_versions: 1,
  users: 1,
  workspace_memberships: 1,
  workspaces: 1,
});

export const academyRuntimeMigrationNames=Object.freeze([
  "0074_academy_codex_verified_admission",
  "0075_academy_official_exam_admission",
  "0076_academy_vps_attestation_provider",
  "0077_academy_audiovisual_exam_admission",
  "0078_academy_collective_exam_admission",
] as const);

/** The existing lineage may contain additional private migrations. Only the
 * exact Academy authorities are relevant to enabling its scheduler route. */
export function assertAcademyRuntimeMigrationLedger(rows:readonly {name:string;checksum:string}[]):void {
  const found=new Map(rows.map(row=>[row.name,row.checksum]));
  if(found.size!==rows.length || academyRuntimeMigrationNames.some(name=>{
    const checksum=found.get(name);
    return checksum!==requiredMigrationChecksums[name] && checksum!==canonicalLfMigrationChecksums[name];
  }))throw new Error("ACADEMY_RUNTIME_MIGRATION_LEDGER_INVALID");
}

export type InitialProductionTemplateContent = Pick<
  CreateTemplateVersionV1Input,
  | "templateVersion"
  | "canvas"
  | "duration"
  | "maximumConcurrentAssets"
  | "zones"
>;

export interface InitialProductionAuthorityBootstrapInput {
  readonly expectedDatabaseName: string;
  readonly occurredAt: string;
  readonly workspace: Readonly<{
    id: string;
    name: string;
    slug: string;
    defaultTimezone: string;
  }>;
  readonly user: Readonly<{
    id: string;
    email: string;
    displayName: string;
  }>;
  readonly channel: Readonly<{
    id: string;
    name: string;
    slug: string;
    niche: string;
    language: string;
    country: string | null;
    timezone: string;
    automationLevel: number;
  }>;
  readonly strategy: Readonly<{
    id: string;
    versionNumber: number;
    content: StrategyContentV1;
  }>;
  readonly template: Readonly<{
    id: string;
    versionNumber: number;
    content: InitialProductionTemplateContent;
  }>;
  readonly credential: Readonly<{
    id: string;
    label: string;
    expiresAt: string | null;
    rawBearerToken: string;
  }>;
}

export type InitialProductionAuthorityBootstrapErrorCode =
  | "BOOTSTRAP_DATABASE_MISMATCH"
  | "BOOTSTRAP_DATABASE_NOT_EMPTY"
  | "BOOTSTRAP_DIVERGENCE"
  | "BOOTSTRAP_INPUT_INVALID"
  | "BOOTSTRAP_MIGRATION_AUTHORITY_INVALID";

export class InitialProductionAuthorityBootstrapError extends Error {
  public constructor(
    public readonly code: InitialProductionAuthorityBootstrapErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "InitialProductionAuthorityBootstrapError";
  }
}

export interface InitialProductionAuthorityBootstrapResult {
  readonly status: "CREATED" | "ALREADY_BOOTSTRAPPED";
  readonly correlationId: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly channelProfileId: string;
  readonly strategyVersionId: string;
  readonly strategyContentHash: string;
  readonly templateVersionId: string;
  readonly templateContentHash: string;
  readonly credentialId: string;
}

export interface InitialProductionAuthorityBootstrapOptions {
  /** Test-only fault injection. It is deliberately unavailable through the CLI. */
  readonly failBeforeCommit?: boolean;
}

interface TableNameRow extends QueryResultRow {
  readonly table_name: string;
}

interface CountRow extends QueryResultRow {
  readonly count: string;
}

interface MigrationRow extends QueryResultRow {
  readonly name: string;
  readonly checksum: string | null;
}

interface AuditRow extends QueryResultRow {
  readonly correlation_id: string | null;
  readonly workspace_id: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string;
  readonly before_summary: unknown;
  readonly after_summary: unknown;
  readonly created_at: Date;
}

interface RootRow extends QueryResultRow {
  readonly value: unknown;
}

function error(
  code: InitialProductionAuthorityBootstrapErrorCode,
  message: string,
): never {
  throw new InitialProductionAuthorityBootstrapError(code, message);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function same(value: unknown, expected: unknown): boolean {
  return canonicalizeJsonValue(value) === canonicalizeJsonValue(expected);
}

function assertCanonicalInput(input: InitialProductionAuthorityBootstrapInput): void {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
  const ids = [
    input.workspace.id,
    input.user.id,
    input.channel.id,
    input.strategy.id,
    input.template.id,
    input.credential.id,
  ];
  if (ids.some((id) => !uuid.test(id)) || new Set(ids).size !== ids.length) {
    return error(
      "BOOTSTRAP_INPUT_INVALID",
      "Bootstrap authority identifiers must be distinct canonical UUIDs.",
    );
  }
  const instant = new Date(input.occurredAt);
  if (
    Number.isNaN(instant.getTime()) ||
    instant.toISOString() !== input.occurredAt ||
    input.expectedDatabaseName.trim() !== input.expectedDatabaseName ||
    input.expectedDatabaseName === ""
  ) {
    return error("BOOTSTRAP_INPUT_INVALID", "Bootstrap request metadata is invalid.");
  }
  if (
    !/^[A-Za-z0-9_-]{43,128}$/u.test(input.credential.rawBearerToken) ||
    new Set(input.credential.rawBearerToken).size < 10
  ) {
    return error("BOOTSTRAP_INPUT_INVALID", "Bootstrap Bearer material is invalid.");
  }
  const expectedTemplateKeys = [
    "canvas",
    "duration",
    "maximumConcurrentAssets",
    "templateVersion",
    "zones",
  ].sort();
  const actualTemplateKeys = Reflect.ownKeys(input.template.content);
  if (
    actualTemplateKeys.some((key) => typeof key !== "string") ||
    actualTemplateKeys.length !== expectedTemplateKeys.length ||
    (actualTemplateKeys as string[]).sort().some(
      (key, index) => key !== expectedTemplateKeys[index],
    )
  ) {
    return error(
      "BOOTSTRAP_INPUT_INVALID",
      "Bootstrap TemplateVersion content properties are invalid.",
    );
  }
}

function createAuthorities(input: InitialProductionAuthorityBootstrapInput): Readonly<{
  strategy: StrategyVersionV1;
  template: TemplateVersionAuthorityV1;
}> {
  const strategyDraft = createStrategyVersionDraftV1({
    strategyVersionId: input.strategy.id,
    workspaceId: input.workspace.id,
    channelProfileId: input.channel.id,
    versionNumber: input.strategy.versionNumber,
    content: input.strategy.content,
    createdAt: input.occurredAt,
    createdBy: input.user.id,
  });
  const strategy = publishStrategyVersionV1(strategyDraft, {
    publishedAt: input.occurredAt,
    publishedBy: input.user.id,
  });

  const templateContent = createTemplateVersionV1({
    templateVersionId: input.template.id,
    workspaceId: input.workspace.id,
    channelProfileId: input.channel.id,
    versionNumber: input.template.versionNumber,
    templateVersion: input.template.content.templateVersion,
    status: "DRAFT",
    canvas: input.template.content.canvas,
    duration: input.template.content.duration,
    maximumConcurrentAssets: input.template.content.maximumConcurrentAssets,
    zones: input.template.content.zones,
    createdAt: input.occurredAt,
    publishedBy: null,
    publishedAt: null,
  });
  const templateDraft = createTemplateVersionAuthorityDraftV1({
    content: templateContent,
    createdBy: input.user.id,
  });
  const template = publishTemplateVersionAuthorityV1(templateDraft, {
    publishedAt: input.occurredAt,
    publishedBy: input.user.id,
  });
  return Object.freeze({ strategy, template });
}

async function assertDatabaseIdentity(
  client: PoolClient,
  expectedDatabaseName: string,
): Promise<void> {
  const result = await client.query<{ database_name: string }>(
    "SELECT current_database() AS database_name",
  );
  if (result.rows[0]?.database_name !== expectedDatabaseName) {
    return error(
      "BOOTSTRAP_DATABASE_MISMATCH",
      "Connected database does not match the explicitly authorized database name.",
    );
  }
}

async function assertMigrationAuthority(client: PoolClient): Promise<void> {
  const exists = await client.query<{ table_name: string | null }>(
    "SELECT to_regclass('public.schema_migrations')::text AS table_name",
  );
  if (exists.rows[0]?.table_name !== "schema_migrations") {
    return error(
      "BOOTSTRAP_MIGRATION_AUTHORITY_INVALID",
      "The schema migration ledger does not exist.",
    );
  }
  const result = await client.query<MigrationRow>(
    "SELECT name, checksum FROM schema_migrations ORDER BY name",
  );
  const expectedMigrations = Object.entries(requiredMigrationChecksums);
  if (result.rows.length !== expectedMigrations.length || result.rows.some(
    (row, index) =>
      row.name !== expectedMigrations[index]?.[0] ||
      row.checksum === null ||
      !sha256Pattern.test(row.checksum) ||
      row.checksum !== expectedMigrations[index]?.[1] &&
      row.checksum !== canonicalLfMigrationChecksums[row.name],
  )) {
    return error(
      "BOOTSTRAP_MIGRATION_AUTHORITY_INVALID",
      "The migration ledger must contain the exact published migration set with checksums.",
    );
  }
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

async function readBusinessTableCounts(
  client: PoolClient,
): Promise<ReadonlyMap<string, number>> {
  const tables = await client.query<TableNameRow>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      AND table_name NOT IN ('schema_migrations', 'google_readiness_state')
    ORDER BY table_name
  `);
  const counts = new Map<string, number>();
  for (const row of tables.rows) {
    const result = await client.query<CountRow>(
      `SELECT count(*)::text AS count FROM ${quoteIdentifier(row.table_name)}`,
    );
    const count = Number(result.rows[0]?.count);
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error("PostgreSQL returned an invalid table count.");
    }
    counts.set(row.table_name, count);
  }
  return counts;
}

function isEmpty(counts: ReadonlyMap<string, number>): boolean {
  return [...counts.values()].every((count) => count === 0);
}

function hasExactBootstrapShape(counts: ReadonlyMap<string, number>): boolean {
  for (const [table, count] of counts) {
    if (count !== (bootstrapTableCounts[table] ?? 0)) return false;
  }
  return Object.keys(bootstrapTableCounts).every((table) => counts.has(table));
}

function afterSummary(
  input: InitialProductionAuthorityBootstrapInput,
  authorities: Readonly<{
    strategy: StrategyVersionV1;
    template: TemplateVersionAuthorityV1;
  }>,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    schemaVersion: "initial-production-authority-bootstrap.v1",
    workspaceId: input.workspace.id,
    userId: input.user.id,
    membershipRole: "OWNER",
    channelProfileId: input.channel.id,
    strategyVersionId: authorities.strategy.strategyVersionId,
    strategyContentHash: authorities.strategy.contentHash,
    templateVersionId: authorities.template.templateVersionId,
    templateContentHash: authorities.template.contentHash,
    credentialId: input.credential.id,
    credentialLabel: input.credential.label,
  });
}

function result(
  status: InitialProductionAuthorityBootstrapResult["status"],
  correlationId: string,
  input: InitialProductionAuthorityBootstrapInput,
  authorities: Readonly<{
    strategy: StrategyVersionV1;
    template: TemplateVersionAuthorityV1;
  }>,
): InitialProductionAuthorityBootstrapResult {
  return Object.freeze({
    status,
    correlationId,
    workspaceId: input.workspace.id,
    userId: input.user.id,
    channelProfileId: input.channel.id,
    strategyVersionId: authorities.strategy.strategyVersionId,
    strategyContentHash: authorities.strategy.contentHash,
    templateVersionId: authorities.template.templateVersionId,
    templateContentHash: authorities.template.contentHash,
    credentialId: input.credential.id,
  });
}

async function oneJsonRow(
  client: PoolClient,
  sql: string,
  values: readonly unknown[],
): Promise<unknown> {
  const query = await client.query<RootRow>(sql, [...values]);
  return query.rows.length === 1 ? query.rows[0]?.value : undefined;
}

async function verifyExactReplay(
  client: PoolClient,
  input: InitialProductionAuthorityBootstrapInput,
  authorities: Readonly<{
    strategy: StrategyVersionV1;
    template: TemplateVersionAuthorityV1;
  }>,
  tokenHash: string,
): Promise<string> {
  const expectedRoots: readonly Readonly<{
    sql: string;
    values: readonly unknown[];
    expected: unknown;
  }>[] = [
    {
      sql: `SELECT jsonb_build_object('id', id, 'name', name, 'slug', slug, 'status', status, 'defaultTimezone', default_timezone, 'settings', settings, 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS value FROM workspaces WHERE id = $1`,
      values: [input.workspace.id],
      expected: { ...input.workspace, status: "ACTIVE", settings: {}, createdAt: input.occurredAt },
    },
    {
      sql: `SELECT jsonb_build_object('id', id, 'email', email, 'displayName', display_name, 'status', status, 'lastLoginAt', last_login_at, 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS value FROM users WHERE id = $1`,
      values: [input.user.id],
      expected: { ...input.user, status: "ACTIVE", lastLoginAt: null, createdAt: input.occurredAt },
    },
    {
      sql: `SELECT jsonb_build_object('workspaceId', workspace_id, 'userId', user_id, 'role', role, 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS value FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2`,
      values: [input.workspace.id, input.user.id],
      expected: { workspaceId: input.workspace.id, userId: input.user.id, role: "OWNER", createdAt: input.occurredAt },
    },
    {
      sql: `SELECT jsonb_build_object('id', id, 'workspaceId', workspace_id, 'name', name, 'slug', slug, 'niche', niche, 'language', language, 'country', country, 'timezone', timezone, 'status', status, 'automationLevel', automation_level, 'currentStrategyVersionId', current_strategy_version_id, 'currentTemplateVersionId', current_template_version_id, 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version) AS value FROM channel_profiles WHERE id = $1`,
      values: [input.channel.id],
      expected: { ...input.channel, workspaceId: input.workspace.id, status: "ACTIVE", currentStrategyVersionId: input.strategy.id, currentTemplateVersionId: input.template.id, createdAt: input.occurredAt, version: 2 },
    },
    {
      sql: "SELECT snapshot AS value FROM strategy_versions WHERE id = $1",
      values: [input.strategy.id],
      expected: authorities.strategy,
    },
    {
      sql: "SELECT snapshot AS value FROM template_versions WHERE id = $1",
      values: [input.template.id],
      expected: authorities.template,
    },
    {
      sql: `SELECT jsonb_build_object('id', id, 'userId', user_id, 'tokenHash', token_hash, 'label', label, 'status', status, 'expiresAt', CASE WHEN expires_at IS NULL THEN NULL ELSE to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END, 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS value FROM api_credentials WHERE id = $1`,
      values: [input.credential.id],
      expected: { id: input.credential.id, userId: input.user.id, tokenHash, label: input.credential.label, status: "ACTIVE", expiresAt: input.credential.expiresAt, createdAt: input.occurredAt },
    },
  ];
  for (const root of expectedRoots) {
    const stored = await oneJsonRow(client, root.sql, root.values);
    if (!same(stored, root.expected)) {
      return error(
        "BOOTSTRAP_DIVERGENCE",
        "Existing bootstrap authority differs from the exact requested root.",
      );
    }
  }

  const audit = await client.query<AuditRow>(`
    SELECT correlation_id, workspace_id, actor_type, actor_id, action,
           resource_type, resource_id, before_summary, after_summary, created_at
    FROM audit_logs
    WHERE action = $1
  `, [bootstrapAction]);
  const row = audit.rows[0];
  if (
    audit.rows.length !== 1 ||
    row === undefined ||
    row.correlation_id === null ||
    row.workspace_id !== input.workspace.id ||
    row.actor_type !== "SYSTEM" ||
    row.actor_id !== bootstrapActorId ||
    row.resource_type !== "WORKSPACE" ||
    row.resource_id !== input.workspace.id ||
    row.before_summary !== null ||
    row.created_at.toISOString() !== input.occurredAt ||
    !same(row.after_summary, afterSummary(input, authorities))
  ) {
    return error(
      "BOOTSTRAP_DIVERGENCE",
      "Existing bootstrap audit evidence differs from the exact requested root.",
    );
  }
  return row.correlation_id;
}

async function insertInitialRoot(
  client: PoolClient,
  input: InitialProductionAuthorityBootstrapInput,
  authorities: Readonly<{
    strategy: StrategyVersionV1;
    template: TemplateVersionAuthorityV1;
  }>,
  tokenHash: string,
): Promise<string> {
  await client.query(
    `INSERT INTO workspaces (id, name, slug, status, default_timezone, settings, created_at, updated_at) VALUES ($1, $2, $3, 'ACTIVE', $4, '{}'::jsonb, $5, $5)`,
    [input.workspace.id, input.workspace.name, input.workspace.slug, input.workspace.defaultTimezone, input.occurredAt],
  );
  await client.query(
    `INSERT INTO users (id, email, display_name, status, last_login_at, created_at) VALUES ($1, $2, $3, 'ACTIVE', NULL, $4)`,
    [input.user.id, input.user.email, input.user.displayName, input.occurredAt],
  );
  await client.query(
    `INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at) VALUES ($1, $2, 'OWNER', $3)`,
    [input.workspace.id, input.user.id, input.occurredAt],
  );
  await client.query(
    `INSERT INTO channel_profiles (id, workspace_id, name, slug, niche, language, country, timezone, status, automation_level, created_at, updated_at, version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ACTIVE', $9, $10, $10, 1)`,
    [input.channel.id, input.workspace.id, input.channel.name, input.channel.slug, input.channel.niche, input.channel.language, input.channel.country, input.channel.timezone, input.channel.automationLevel, input.occurredAt],
  );

  const strategyRepository = new PostgresStrategyVersionRepository(client);
  const templateRepository = new PostgresTemplateVersionAuthorityRepository(client);
  const currentRepository = new PostgresCurrentAuthorityRepository(client);
  const strategyDraft = createStrategyVersionDraftV1({
    strategyVersionId: input.strategy.id,
    workspaceId: input.workspace.id,
    channelProfileId: input.channel.id,
    versionNumber: input.strategy.versionNumber,
    content: input.strategy.content,
    createdAt: input.occurredAt,
    createdBy: input.user.id,
  });
  const templateDraft = createTemplateVersionAuthorityDraftV1({
    content: createTemplateVersionV1({
      templateVersionId: input.template.id,
      workspaceId: input.workspace.id,
      channelProfileId: input.channel.id,
      versionNumber: input.template.versionNumber,
      templateVersion: input.template.content.templateVersion,
      status: "DRAFT",
      canvas: input.template.content.canvas,
      duration: input.template.content.duration,
      maximumConcurrentAssets: input.template.content.maximumConcurrentAssets,
      zones: input.template.content.zones,
      createdAt: input.occurredAt,
      publishedBy: null,
      publishedAt: null,
    }),
    createdBy: input.user.id,
  });
  await strategyRepository.insertDraft(strategyDraft);
  await strategyRepository.publish(authorities.strategy);
  await templateRepository.insertDraft(templateDraft);
  await templateRepository.publish(authorities.template);
  const current = await currentRepository.setCurrent({
    workspaceId: input.workspace.id,
    channelProfileId: input.channel.id,
    expectedChannelVersion: 1,
    strategy: {
      strategyVersionId: authorities.strategy.strategyVersionId,
      versionNumber: authorities.strategy.versionNumber,
      contentHash: authorities.strategy.contentHash,
    },
    template: {
      templateVersionId: authorities.template.templateVersionId,
      versionNumber: authorities.template.versionNumber,
      contentHash: authorities.template.contentHash,
    },
  });
  if (current.channelVersion !== 2) {
    throw new Error("Current authority update returned an unexpected version.");
  }

  await client.query(
    `INSERT INTO api_credentials (id, user_id, token_hash, label, status, expires_at, created_at, last_used_at) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, NULL)`,
    [input.credential.id, input.user.id, tokenHash, input.credential.label, input.credential.expiresAt, input.occurredAt],
  );
  const correlationId = randomUUID();
  await client.query(
    `INSERT INTO audit_logs (id, workspace_id, actor_type, actor_id, action, resource_type, resource_id, correlation_id, before_summary, after_summary, ip_hash, created_at) VALUES ($1, $2::uuid, 'SYSTEM', $3, $4, 'WORKSPACE', $2::text, $5, NULL, $6::jsonb, NULL, $7)`,
    [randomUUID(), input.workspace.id, bootstrapActorId, bootstrapAction, correlationId, JSON.stringify(afterSummary(input, authorities)), input.occurredAt],
  );
  return correlationId;
}

export async function bootstrapInitialProductionAuthority(
  pool: Pool,
  input: InitialProductionAuthorityBootstrapInput,
  options: InitialProductionAuthorityBootstrapOptions = {},
): Promise<InitialProductionAuthorityBootstrapResult> {
  assertCanonicalInput(input);
  const authorities = createAuthorities(input);
  const tokenHash = sha256(input.credential.rawBearerToken);
  const client = await pool.connect();
  let lockHeld = false;
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [bootstrapLockName]);
    lockHeld = true;
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    try {
      await assertDatabaseIdentity(client, input.expectedDatabaseName);
      await assertMigrationAuthority(client);
      const counts = await readBusinessTableCounts(client);
      if (isEmpty(counts)) {
        const correlationId = await insertInitialRoot(client, input, authorities, tokenHash);
        if (options.failBeforeCommit === true) {
          throw new Error("Injected bootstrap failure before commit.");
        }
        await client.query("COMMIT");
        return result("CREATED", correlationId, input, authorities);
      }
      if (!hasExactBootstrapShape(counts)) {
        return error(
          "BOOTSTRAP_DATABASE_NOT_EMPTY",
          "Database contains rows outside the exact initial bootstrap root.",
        );
      }
      const correlationId = await verifyExactReplay(client, input, authorities, tokenHash);
      await client.query("COMMIT");
      return result("ALREADY_BOOTSTRAPPED", correlationId, input, authorities);
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw cause;
    }
  } finally {
    if (lockHeld) {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [bootstrapLockName]).catch(() => undefined);
    }
    client.release();
  }
}
