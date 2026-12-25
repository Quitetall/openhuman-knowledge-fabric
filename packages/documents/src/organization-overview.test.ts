import { describe, expect, it } from 'vitest';
import { overviewStatementText } from './organization-overview.js';

describe('overviewStatementText', () => {
  it('names a role assignment granted before titles were written in words by its role in words', () => {
    // kf-vps-1's founding grant, made before a724008d.
    expect(
      overviewStatementText({
        objectType: 'role_assignment',
        title: 'system_administrator assignment (founding)',
        lifecycleState: 'active',
      }),
    ).toBe('Role assignment “System administrator assignment (founding)” is active.');
    expect(
      overviewStatementText({
        objectType: 'role_assignment',
        title: 'performer assignment (service: storage-steward)',
        lifecycleState: 'active',
      }),
    ).toBe('Role assignment “Performer assignment (service: storage-steward)” is active.');
  });

  it('leaves a title already in words, and any other record’s title, as it is', () => {
    expect(
      overviewStatementText({
        objectType: 'role_assignment',
        title: 'Chief executive assignment',
        lifecycleState: 'active',
      }),
    ).toBe('Role assignment “Chief executive assignment” is active.');
    expect(
      overviewStatementText({
        objectType: 'controlled_document',
        title: 'uk_01 inspection assignment',
        lifecycleState: null,
      }),
    ).toBe('Controlled document “uk_01 inspection assignment”.');
  });
});
