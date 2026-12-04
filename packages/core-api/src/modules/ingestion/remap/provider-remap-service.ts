import type { FastifyBaseLogger } from 'fastify';
import type { ProviderRemapRepository } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, type SportLeague } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import type { RemapProviderJobPayload } from './provider-remap-job-requests';

export interface ProviderRemapServiceDeps {
  remap: ProviderRemapRepository;
  sportLeagues: { findById(id: string): Promise<SportLeague | null> };
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveLeagueValuesOfProvider'>;
  logger?: FastifyBaseLogger;
}

/** What one re-map run found. */
export interface ProviderRemapResult {
  changedCount: number;
  result: { missingMappings: number };
}

/**
 * The REMAP_PROVIDER job (#2032, slice 28): before a sport league switches its sync to another
 * provider league it is mapped to, checks the data that migration supplies and re-maps what the
 * feed and root admins gave the current one. Everything it cannot match is an ERROR finding, so
 * the switch waits on it; nothing is ever matched by name.
 */
export class ProviderRemapService {
  constructor(private readonly deps: ProviderRemapServiceDeps) {}

  async run(payload: RemapProviderJobPayload): Promise<ProviderRemapResult> {
    const league = await this.deps.sportLeagues.findById(payload.sportLeagueId);
    const fromId = league?.selectedProviderMapping?.id ?? null;
    const to = await this.deps.remap.findMapping(payload.sportLeagueId, payload.sportLeagueProviderMappingId);
    const from = fromId === null ? null : await this.deps.remap.findMapping(payload.sportLeagueId, fromId);
    if (from === null || to === null || from.id === to.id) {
      this.deps.logger?.info({ action: 'ingestion.remap.nothingToRemap', ...payload, from: fromId }, 'A provider re-map found no other mapping to re-map onto');
      return { changedCount: 0, result: { missingMappings: 0 } };
    }
    const missing = await this.deps.remap.findMissingDataMappings(from, to);
    await this.deps.findings.raise(missing.map((value) => ({
      kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: payload.sportLeagueId,
      sportEventId: null,
      providerId: from.providerRowId,
      providerValue: value.providerValue,
      providerSeasonPlace: value.providerSeasonPlace,
      providerValueName: `${value.name}: none at ${to.providerName} ${to.providerLeagueCode}`,
      participantId: value.participantId,
    })));
    await this.deps.findings.resolveLeagueValuesOfProvider({
      kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING,
      sportLeagueId: payload.sportLeagueId,
      providerId: from.providerRowId,
      exceptProviderValues: missing.flatMap((value) => (value.providerValue === null ? [] : [value.providerValue])),
    });
    this.deps.logger?.info({ action: 'ingestion.remap.checked', ...payload, missingMappings: missing.length }, 'Checked a provider re-map\'s data mappings');
    return { changedCount: 0, result: { missingMappings: missing.length } };
  }
}
