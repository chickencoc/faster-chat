import { migration as initialSchema } from "./001_initial_schema.js";
import { migration as addExistingColumns } from "./002_add_existing_columns.js";
import { migration as messageFilesJunction } from "./003_message_files_junction.js";
import { migration as backfillMessageFilesId } from "./004_backfill_message_files_id.js";
import { migration as messageFilesCompositePk } from "./005_message_files_composite_pk.js";
import { migration as invites } from "./006_invites.js";
import { migration as addLastActive } from "./007_add_last_active.js";
import { migration as addFileFavorites } from "./008_add_file_favorites.js";
import { migration as addModelImageToImage } from "./009_add_model_image_to_image.js";
import { migration as disableRemovedProviders } from "./010_disable_removed_providers.js";
import { migration as hideEmptyChats } from "./011_hide_empty_chats.js";
import { migration as chatModelSettings } from "./012_chat_model_settings.js";
import { migration as userEmail } from "./013_user_email.js";
import { migration as sessionSecurity } from "./014_session_security.js";
import { migration as openAIModelUsage } from "./015_openai_model_usage.js";
import { migration as openAIToolUsage } from "./016_openai_tool_usage.js";
import { migration as openAIDailyUsage } from "./017_openai_daily_usage.js";
import { migration as backfillWebSearchDates } from "./018_backfill_web_search_dates.js";
import { migration as chatSuggestions } from "./019_chat_suggestions.js";
import { migration as sites } from "./020_sites.js";
import { migration as siteSessions } from "./021_site_sessions.js";
import { migration as sharedSuggestions } from "./022_shared_suggestions.js";
import { migration as siteKeys } from "./023_site_keys.js";

export const migrations = [
  initialSchema,
  addExistingColumns,
  messageFilesJunction,
  backfillMessageFilesId,
  messageFilesCompositePk,
  invites,
  addLastActive,
  addFileFavorites,
  addModelImageToImage,
  disableRemovedProviders,
  hideEmptyChats,
  chatModelSettings,
  userEmail,
  sessionSecurity,
  openAIModelUsage,
  openAIToolUsage,
  openAIDailyUsage,
  backfillWebSearchDates,
  chatSuggestions,
  sites,
  siteSessions,
  sharedSuggestions,
  siteKeys,
];
