import {
  Config, PiAiAdapter, LlmError, checkedApiKey, requireMethod, resolveImageAttachmentAccess,
} from './host.mjs';
import { buildProfiles, ROUTE, LABEL } from './profiles.mjs';
import { discoverGoModels } from './discovery.mjs';
import { createCatalogStore } from './catalog-store.mjs';
import { createGoSpecializedClient } from './specialized.mjs';

export { Config };
export const name = 'llm-opencode-go-second';
export const inject = ['llm', 'credentials'];

export function apply(ctx, config, options = {}) {
  requireMethod(ctx.llm?.registerAdapter, 'llm.registerAdapter');
  requireMethod(ctx.get('credentials')?.resolve, 'credentials.resolve');
  requireMethod(config?.providers?.get, 'config.providers.get');
  const unavailable = feature => ctx.logger.warn(`OpenCode Go · 2 暂时无法使用 ${feature}，已有聊天模型仍可使用。`);
  const catalog = createCatalogStore({ file: options.cacheFile, onWarning: message => ctx.logger.warn(message) });
  const settingsNs = ctx.fiber.entry?.options.id ?? name;
  let lastRaw, lastProfiles, lastVersion;
  const profiles = () => {
    const raw = config.providers.get();
    if (raw !== lastRaw || !lastProfiles || lastVersion !== catalog.version) {
      const next = buildProfiles(raw, catalog.models, { allowMissingMetadata: true });
      lastRaw = raw; lastProfiles = next; lastVersion = catalog.version;
    }
    return lastProfiles;
  };
  const resolveApiKey = async (provider, profile) => {
    if (provider !== ROUTE) throw new LlmError('This plugin does not own that connection', 'NO_ADAPTER');
    const value = (await ctx.get('credentials')?.resolve(profile.apiKeyEnv))?.value;
    if (!value) throw new LlmError('The second Go connection has no configured API key', 'MISSING_CREDENTIAL');
    return checkedApiKey(value);
  };
  profiles();
  ctx.on('internal/config', function (fiber, next) {
    const raw = next();
    // Older Cordis binds the owner as this, newer versions pass it explicitly.
    if (fiber === ctx.fiber || this === ctx.fiber) buildProfiles(Config(raw).providers.get(), catalog.models);
    return raw;
  });
  const adapter = new PiAiAdapter({
    profiles, resolveApiKey,
    auth: {
      credentials: { read: async () => undefined, list: async () => [], modify: async () => { throw new Error('Go uses the DSH credential service'); }, delete: async () => {} },
      authContext: { env: async () => undefined, fileExists: async () => false },
    },
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => {
      requireMethod(resolveImageAttachmentAccess, 'dsh-llm.resolveImageAttachmentAccess');
      return resolveImageAttachmentAccess(attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref);
    },
    onReplayDegrade: ({ reason }) => ctx.logger.warn(`${name}: history replay used provider-neutral content (${reason})`),
  });
  let registration;
  let directory;
  const hasDirectory = typeof ctx.llm.registerConfigurableProviders === 'function';
  if (!hasDirectory) unavailable('模型设置卡片 (llm.registerConfigurableProviders)');
  const update = () => {
    const current = profiles();
    const routes = [...current.keys()];
    if (registration) {
      requireMethod(registration.replace, 'llm.registerAdapter().replace');
      registration.replace(routes);
    } else if (routes.length) registration = ctx.llm.registerAdapter(routes, adapter);
    if (!hasDirectory) return;
    const entries = [{
      provider: ROUTE, displayName: current.get(ROUTE)?.displayName ?? LABEL,
      settingsNs, settingsPath: ['providers', ROUTE], declared: true,
    }];
    if (!directory) directory = ctx.llm.registerConfigurableProviders(entries);
    else if (typeof directory.replace === 'function') directory.replace(entries);
    else unavailable('设置卡片热更新 (directory.replace)');
  };
  update();
  const resolveSecondKey = () => {
    const profile = profiles().get(ROUTE);
    if (!profile) throw new LlmError('The second Go connection is not configured', 'MISSING_CREDENTIAL');
    return resolveApiKey(ROUTE, profile);
  };
  const discover = (request, signal, refreshMetadata = false) => discoverGoModels(request, resolveSecondKey, signal, catalog, refreshMetadata);
  if (typeof ctx.llm.registerModelDiscovery === 'function') ctx.llm.registerModelDiscovery(settingsNs, discover);
  else unavailable('手动刷新 (llm.registerModelDiscovery)');
  ctx.inject(['tools'], async child => {
    if (typeof child.tools?.register !== 'function') return unavailable('专用工具 (tools.register)');
    const module = await import('./specialized-tools.mjs').catch(() => undefined);
    if (!module) return unavailable('专用工具 (dsh-tools.defineTool)');
    module.registerGoSpecializedTools(child, createGoSpecializedClient({ resolveKey: resolveSecondKey }));
  });
  ctx.on('loader/volatile-update', update);
  ctx.inject(['settings'], child => {
    if (typeof child.settings?.configure !== 'function') return unavailable('设置编辑 (settings.configure)');
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
}
