import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import firebaseConfig from '../../../firebase-applet-config.json';
import { isFirestoreAvailable, resolveFirestoreConfig } from '../../services/firebase';

describe('Client Firestore Default Database Config Regression', () => {
  it('enables isFirestoreAvailable for the shipped firebase-applet-config.json even without firestoreDatabaseId', () => {
    const resolved = resolveFirestoreConfig(
      firebaseConfig as { projectId?: string; firestoreDatabaseId?: string }
    );
    assert.equal(resolved.isAvailable, true);
    assert.equal(resolved.databaseId, '(default)');
    assert.equal(isFirestoreAvailable, true);
  });

  it('defaults missing or blank firestoreDatabaseId to "(default)" and preserves explicit named DBs', () => {
    assert.deepEqual(resolveFirestoreConfig({ projectId: 'demo-proj' }), {
      isAvailable: true,
      databaseId: '(default)',
    });
    assert.deepEqual(resolveFirestoreConfig({ projectId: 'demo-proj', firestoreDatabaseId: '   ' }), {
      isAvailable: true,
      databaseId: '(default)',
    });
    assert.deepEqual(
      resolveFirestoreConfig({ projectId: 'demo-proj', firestoreDatabaseId: 'custom-db' }),
      {
        isAvailable: true,
        databaseId: 'custom-db',
      }
    );
    assert.deepEqual(resolveFirestoreConfig({ projectId: '' }), {
      isAvailable: false,
      databaseId: '(default)',
    });
  });

  it('DeploymentCheckCard displays Firestore (client) available yes/no status', () => {
    const cardSrc = fs.readFileSync(path.resolve('src/components/DeploymentCheckCard.tsx'), 'utf8');
    assert.match(cardSrc, /Firestore \(client\) available/);
    assert.match(cardSrc, /deployment-client-firestore-status/);
    assert.match(cardSrc, /isFirestoreAvailable/);
  });
});
