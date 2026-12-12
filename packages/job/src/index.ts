import { createSupabaseClientFromSecrets } from './lib/supabase.js';
import { runSync } from './jobs/sync.js';
import { runGenerate } from './jobs/generate.js';
import { runPickupCompilation } from './jobs/render-pickup-compilation.js';
import { generateStorePickup } from './jobs/generate-store-pickup.js';
import { runGeneratePelekaPostal } from './jobs/generate-peleka-postal.js';
import { runRefreshPelekaPostal } from './jobs/refresh-peleka-postal.js';
import { runRegeneratePage } from './jobs/regenerate-page.js';
import { runWatchdog } from './jobs/watchdog.js';
import { runPublishBuybackSheet } from './jobs/publish-buyback-sheet.js';
import { publishTokyoPostalSheet } from './lib/tokyo-postal-sheet.js';
import { runRenderCustomBuyback } from './jobs/render-custom-buyback.js';
import { runTokyoBuybackSync } from './jobs/tokyo-buyback-sync.js';
import { runPublishPelekaCatalog } from './jobs/publish-peleka-catalog.js';
import { sendDiscordNotification, COLOR } from './lib/discord.js';

async function main() {
  const jobName = process.env.JOB_NAME || 'healthcheck';
  console.log(`[Haraka Job] Starting: ${jobName}`);

  try {
    switch (jobName) {
      case 'tokyo-buyback-sync':
        await runTokyoBuybackSync({ dryRun: process.env.DRY_RUN === 'true' });
        break;
      case 'sync':
        await runSync();
        break;
      case 'generate':
        await runGenerate();
        break;
      case 'render-pickup-compilation':
        await runPickupCompilation(await createSupabaseClientFromSecrets(), process.env.PICKUP_EDITION_ID, process.env.COMPILATION_REQUEST_ID);
        break;
      case 'generate-store-pickup':
        await generateStorePickup(process.env.RUN_ID, { localOutput: process.env.STORE_PICKUP_OUTPUT_DIR });
        break;
      case 'generate-peleka-postal':
        await runGeneratePelekaPostal();
        break;
      case 'refresh-peleka-postal':
        await runRefreshPelekaPostal();
        break;
      case 'regenerate-page':
        await runRegeneratePage();
        break;
      case 'publish-peleka-catalog':
        await runPublishPelekaCatalog();
        break;
      case 'watchdog':
        await runWatchdog();
        break;
      case 'publish-buyback-sheet':
        await runPublishBuybackSheet();
        break;
      case 'publish-tokyo-postal-sheet':
        if (process.env.STORE_NAME !== 'manman-akihabara' || !process.env.RUN_ID || !process.env.TOKYO_POSTAL_SPREADSHEET_ID) {
          throw new Error('Tokyo store, RUN_ID and TOKYO_POSTAL_SPREADSHEET_ID are required');
        }
        await publishTokyoPostalSheet(await createSupabaseClientFromSecrets(), process.env.RUN_ID);
        break;
      case 'render-custom-buyback':
        await runRenderCustomBuyback();
        break;
      case 'healthcheck':
        await runHealthcheck();
        break;
      default:
        throw new Error(`Unknown job: ${jobName}`);
    }
    const deliveryStep = process.env.STORE_NAME === 'manman-akihabara' &&
      ['generate','generate-store-pickup','render-pickup-compilation'].includes(jobName);
    console.log(`[Haraka Job] ${jobName} ${deliveryStep ? 'step finished' : 'completed successfully'}`);
    process.exit(0);
  } catch (error) {
    console.error(`[Haraka Job] ${jobName} failed:`, error);
    try {
      if (!(jobName === 'generate-store-pickup' && process.env.STORE_PICKUP_OUTPUT_DIR)) await sendDiscordNotification({
        title: `🔴 ジョブ異常終了: ${jobName}`,
        description: error instanceof Error ? error.message : String(error),
        color: COLOR.ERROR,
        fields: [
          { name: 'ジョブ', value: jobName, inline: true },
          { name: 'トリガー', value: process.env.TRIGGER || 'unknown', inline: true },
        ],
      });
    } catch {
      // Discord 通知失敗は無視
    }
    process.exit(1);
  }
}

async function runHealthcheck() {
  const supabase = await createSupabaseClientFromSecrets();
  const { data, error } = await supabase.from('run').select('id').limit(1);
  if (error) throw new Error(`Supabase: ${error.message}`);
  console.log('Supabase: OK');
}

main();
