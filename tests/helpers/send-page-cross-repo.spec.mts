import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryState, resetMemoryStateForTesting } from '../../../B-web/server/repositories/runtime';
import { storyMailboxNativeRoutes } from '../../../B-web/server/_core/storyMailboxNative';
import { bridgeSignature } from '../../../B-web/server/_core/shiguangBridgeSignature';
import { createStory } from '../../../B-web/server/repositories/stories';
import { ENV } from '../../../B-web/server/_core/env';
import { webStoryRef } from '../../../B-web/server/services/wechatStoryRef';
import type { User } from '../../../B-web/drizzle/schema';

const webRequire = createRequire(resolve(import.meta.dirname, '../../../B-web/package.json'));
const express = webRequire('express');
const requireA = createRequire(import.meta.url);
const { runMailbox } = requireA('../../cloudfunctions/drinkingTimeBridge/mailbox');
const { createStoryService } = requireA('../../cloudfunctions/storyBooks/service');
const { webBookClient } = requireA('../../cloudfunctions/storyBooks/webBookClient');
const { subjectFor } = requireA('../../cloudfunctions/storyBooks/peopleCollaboration');
const { fixture } = requireA('./story-access-fixture');
vi.mock('../../../B-web/server/services/accountIdentity', () => ({
  accountDatabaseReady: async () => true,
  allowShiguangBridgeAttempt: async () => true,
  allowShiguangDesktopTransferAttempt: async () => true,
  findWechatWalletOwner: async (subject: string) => memoryState.accountIdentities.find(row => row.subject === subject)?.userId ?? null,
}));
vi.mock('../../../B-web/server/repositories/shiguangBridgeNonces', () => ({ claimShiguangBridgeNonce: async () => true }));

async function pageOf(load: () => Promise<unknown>) {
  let def: any;
  vi.stubGlobal('Page', (value: unknown) => { def = value; });
  await load();
  expect(def).toBeDefined();
  return { ...def, hidden: false, data: structuredClone(def.data), setData(values: object, cb?: () => void) { Object.assign(this.data, values); cb?.(); } };
}

describe('actual send and receive page handlers across A and B', () => {
  it('uses the verified web ref and chapter zero, keeps approval, and re-invites above the revoked version', async () => {
    resetMemoryStateForTesting();
    const appid = 'wx86ae3e9d507ce52d';
    const bridgeKey = 'test-only-ordinary-bridge-key-long-enough';
    const peopleKey = 'test-only-people-bridge-key-long-enough';
    Object.entries({ WECHAT_MAILBOX_ENABLED: 'true', WECHAT_MAILBOX_PUBLIC_ORIGIN: 'https://www.drinkingtime.top',
      CHAPTER_PACKAGE_ENABLED: 'true', SHIGUANG_BRIDGE_SECRET: bridgeKey, STORY_WEB_PEOPLE_SECRET: peopleKey,
      STORY_WEB_PEOPLE_ENABLED: 'true', STORY_WEB_PEOPLE_USER_IDS: '1,2', JWT_SECRET: randomUUID() + randomUUID(),
    }).forEach(([key, value]) => vi.stubEnv(key, value));
    const oldCookieSecret = ENV.cookieSecret;
    (ENV as { cookieSecret: string }).cookieSecret = randomUUID() + randomUUID();
    const app = express();
    app.use('/api/shiguang', storyMailboxNativeRoutes());
    const server = createServer(app);
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/shiguang`;
    const wire: Array<{ body: any; channel: string; status: number; error?: string }> = [];
    async function post(route: string, body: unknown, key: string, check: (ct: string, json: any) => string) {
      const ts = String(Date.now()), nonce = randomUUID();
      const reply = await fetch(base + route, { method: 'POST', body: JSON.stringify(body), headers: {
        'content-type': 'application/json', 'x-shiguang-timestamp': ts, 'x-shiguang-nonce': nonce,
        'x-shiguang-signature': bridgeSignature(key, route, ts, nonce, body),
      } });
      const data = await reply.json() as { error?: string };
      const invalid = reply.ok ? check(reply.headers.get('content-type') || '', data) : data.error || 'unavailable';
      wire.push({ body, channel: key === bridgeKey ? 'bridge' : 'people', status: reply.status, error: invalid || undefined });
      if (invalid) throw new Error(invalid);
      return data;
    }
    try {
      const owner = { APPID: appid, OPENID: 'owner_fixture' }, peer = { APPID: appid, OPENID: 'peer_fixture' };
      const ownerSubject = subjectFor(appid, owner.OPENID), peerSubject = subjectFor(appid, peer.OPENID);
      const at = new Date();
      memoryState.users.push({ id: 1, name: '故事主人' } as User, { id: 2, name: '测试朋友' } as User);
      for (const [userId, subject] of [[1, ownerSubject], [2, peerSubject]] as const) {
        memoryState.accountIdentities.push({ id: userId, userId, provider: 'wechat', subject, verifiedAt: at, createdAt: at, updatedAt: at });
      }
      const { id } = await createStory({ userId: 1, title: '虚构渡口', body: { publishing: {
        activePlatform: 'wechat_moments', drafts: { wechat_moments: { content: { title: '虚构渡口', body: '这里是用于合同验收的平台发布稿。' } } },
      } } });
      const ref = webStoryRef(ownerSubject, 1, id), localId = ref.replace('story-web-', 'story-websync-');
      const { repo, account } = fixture();
      const { familyId } = account(owner.OPENID);
      const peerAccount = account(peer.OPENID);
      const client = webBookClient({ STORY_WEB_PEOPLE_ENABLED: 'true', STORY_WEB_PEOPLE_SECRET: peopleKey,
        DRINKING_TIME_BRIDGE_BASE_URL: 'https://www.drinkingtime.top' },
      (_base: string, route: string, body: unknown, key: string, check: (ct: string) => string) => post(route, body, key, check), 0);
      const service = createStoryService(repo, { accessEnabled: true, rulesReady: true, invitationsEnabled: true, copyReceiveEnabled: true,
        bootstrapAppId: appid, sharedReadFamilyIds: [familyId, peerAccount.familyId], approveChapterText: async () => true,
        inviteCode: async () => Buffer.from('fake image'), ...client });
      await service(owner, { action: 'capabilities' });
      await service(peer, { action: 'capabilities' });
      let actor = owner, created: any;
      const actions: any[] = [];
      vi.stubGlobal('wx', { env: { USER_DATA_PATH: '/tmp' }, hideShareMenu() {}, redirectTo() {},
        getFileSystemManager: () => ({ writeFile: ({ success }: any) => success() }),
        setClipboardData: ({ success }: any) => success(),
        arrayBufferToBase64: (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64'),
        cloud: { callFunction: async ({ name, data }: any) => {
          actions.push(data);
          const result = name === 'storyBooks' ? await service(actor, data) : await runMailbox(data, actor, {
            origin: 'https://www.drinkingtime.top', moderate: async () => true,
            post: (route: string, body: unknown, check: (ct: string, json: any) => string) => post(route, body, bridgeKey, check),
          });
          if (data.action === 'inviteCreate') created = result;
          return { result };
        } },
      });
      const send = await pageOf(() => import('../../miniprogram/packages/story-sharing/pages/send/index'));
      const receive = await pageOf(() => import('../../miniprogram/packages/story-sharing/pages/invite/index'));
      send.onLoad({ storyId: localId, revisionId: 'revision-test', version: '1', sourceView: 'chapter', chapterId: 'chapter-web-0' });
      // Inject only the already saved local manuscript; all cloud request parameters come from the page.
      send.snapshot = { storyId: localId, revisionId: 'revision-test', version: 1, chapters: [], title: '虚构渡口', coverImageId: '' };
      await send.resolveSendContext(send.epoch);
      expect(wire[0]).toMatchObject({ channel: 'bridge', status: 200, body: { command: { op: 'sendContext', ref, chapterId: 0 } } });
      expect(send.sendContext.ref).toBe(ref);
      const draftKey = send.sendContext.scopes.chapters[0].key;
      expect(draftKey).toMatch(/^chapter-web-[a-f0-9]{40}$/);
      send.chooseChapters({ detail: { value: [draftKey] } });
      await send.copyWebLink();
      expect(send.data.webLinkReady, send.data.codeNotice).toBe(true);
      await send.revokeWebLink();
      expect(send.data.webLinkReady).toBe(false);
      const mutations = wire.filter(row => ['createWebInvite', 'revokeWebInvite'].includes(row.body.command?.op));
      expect(mutations).toHaveLength(2);
      expect(mutations[0]).toMatchObject({ channel: 'bridge', status: 200, body: { command: { ref, chapterIds: [0] } } });
      expect(mutations[1]).toMatchObject({ channel: 'bridge', status: 200, body: { command: { ref } } });
      await expect(post('/mailbox', mutations[0].body, peopleKey, () => '')).rejects.toThrow('invalid_signature');
      await expect(post('/mailbox', mutations[1].body, peopleKey, () => '')).rejects.toThrow('invalid_signature');
      await send.checkInvitationCapability(send.epoch);
      expect(send.authorInviteAvailable).toBe(true);
      async function invite(track: string, name: string) {
        actor = owner;
        send.chooseTrack({ currentTarget: { dataset: { track } } });
        send.setData({ inviteeName: name });
        const start = wire.length;
        await send.prepareInvitation();
        const trace = wire.slice(start).map(({ body, channel, status, error }) => [body.command?.op || body.action, channel, status, error]);
        expect(send.data.shareReady, `${send.data.inviteNotice}: ${JSON.stringify(trace)}`).toBe(true);
        const last = actions.filter(row => row.action === 'inviteCreate').at(-1);
        expect(last).toMatchObject({ storyId: ref, chapterIds: [draftKey], permissions: { copy: true, edit: false, forward: false } });
        const { token, invitationId } = created;
        actor = peer;
        receive.onLoad({ token });
        await receive.refresh();
        if (track === 'public') {
          expect(receive.data.status.requireApproval).toBe(true);
          await expect(service(peer, { action: 'inviteAccept', token })).rejects.toMatchObject({ code: 'STORY_INVITE_APPROVAL_REQUIRED' });
        }
        await receive.accept();
        expect(actions.filter(row => ['inviteApply', 'inviteAccept'].includes(row.action)).at(-1).action).toBe(track === 'public' ? 'inviteApply' : 'inviteAccept');
        if (track === 'public') {
          expect(receive.data.status.status, receive.data.notice).toBe('pending');
          const { applicantId, verificationCode } = receive.data.status;
          const inspection = await client.inspectCollaboration(owner, ref, peerSubject);
          expect(inspection.alreadyCollaborating).toBe(false);
          await service(owner, { action: 'inviteDecide', familyId, storyId: ref, invitationId, applicantId, verificationCode, decision: 'approve' });
        } else {
          expect(receive.data.status.status, receive.data.notice).toBe('approved');
          expect(receive.data.status.verificationCode).toBe('');
        }
        expect((await client.inspectCollaboration(owner, ref, peerSubject)).alreadyCollaborating).toBe(true);
        return invitationId;
      }
      const first = await invite('private', '测试朋友');
      const grant = await client.inspectCollaboration(owner, ref, peerSubject);
      expect(grant).toMatchObject({ grantVersion: 1, grantState: 'active', grantedChapterIds: [0] });
      // Advance B independently, forcing an actual stale response on A's downgrade (version 2).
      const initialSync = wire.find(row => row.body.action === 'syncCollaboration')!.body;
      await post('/mailbox', { ...initialSync, grantVersion: 7 }, peopleKey, () => '');
      await service(owner, { action: 'inviteSetAccess', familyId, storyId: ref, invitationId: first,
        permissions: { read: true, copy: false, edit: false } });
      const down = wire.filter(row => row.body.reason === 'demoted_to_reader');
      expect(down.map(row => [row.body.grantVersion, row.status])).toEqual([[2, 409], [7, 200]]);
      expect(await client.inspectCollaboration(owner, ref, peerSubject)).toMatchObject({ grantVersion: 7, grantState: 'revoked', alreadyCollaborating: false });
      const readOnly = await service(peer, { action: 'sharedRead', familyId, storyId: ref, chapterIds: [draftKey] });
      expect(readOnly.capabilities.copy).toBe(false);
      await service(owner, { action: 'inviteRevoke', familyId, storyId: ref, invitationId: first });
      const revoked = await client.inspectCollaboration(owner, ref, peerSubject);
      expect(revoked).toMatchObject({ grantVersion: 8, grantState: 'revoked' });
      await expect(service(peer, { action: 'sharedRead', familyId, storyId: ref, chapterIds: [draftKey] })).rejects.toThrow();
      // Also cover a B-side revoked watermark that is newer than A's when explicitly re-invited.
      await client.revokeCollaboration(owner, ref, peerSubject, first, { reason: 'revoked', grantVersion: 12 });
      await invite('public', '测试朋友再次邀请');
      expect(await client.inspectCollaboration(owner, ref, peerSubject)).toMatchObject({ grantVersion: 13, grantState: 'active', grantedChapterIds: [0] });
      expect(wire.filter(row => row.body.action === 'syncCollaboration').map(row => [row.body.grantVersion, row.status]))
        .toEqual([[1, 200], [7, 200], [9, 409], [13, 200]]);

      // The page sends unbound cards. Separately exercise the existing bound
      // recipient path, which creates its grant in inviteAccept, not inviteDecide.
      const bound = { APPID: appid, OPENID: 'bound_fixture' };
      const boundSubject = subjectFor(appid, bound.OPENID);
      const boundAccount = account(bound.OPENID);
      await service(bound, { action: 'capabilities' });
      vi.stubEnv('STORY_WEB_PEOPLE_USER_IDS', '1,2,3');
      memoryState.users.push({ id: 3, name: '已绑定朋友' } as User);
      memoryState.accountIdentities.push({ id: 3, userId: 3, provider: 'wechat', subject: boundSubject, verifiedAt: at, createdAt: at, updatedAt: at });
      await repo.set('family_members', `${familyId}_bound`, { familyId, memberId: 'bound', accountId: boundAccount.accountId, name: '已绑定朋友', relation: '朋友' });
      const direct = await service(owner, { action: 'inviteCreate', familyId, storyId: ref, chapterIds: [draftKey], targetMemberId: 'bound', permissions: { read: true, copy: true } });
      actor = bound;
      receive.onLoad({ token: direct.token });
      await receive.refresh();
      await receive.accept();
      expect(receive.data.status.status, receive.data.notice).toBe('approved');
      const grantRow = (await repo.all('story_grants', familyId)).find((row: any) => row.invitationId === direct.invitationId);
      expect(grantRow).toMatchObject({ version: 1, status: 'active' });
      expect(wire.filter(row => row.body.action === 'syncCollaboration' && row.body.peerSubject === boundSubject))
        .toMatchObject([{ status: 200, body: { grantVersion: grantRow.version, chapterIds: [0] } }]);
      expect(await client.inspectCollaboration(owner, ref, boundSubject)).toMatchObject({ grantVersion: grantRow.version, grantState: 'active' });
    } finally {
      await new Promise<void>(done => server.close(() => done()));
      (ENV as { cookieSecret: string }).cookieSecret = oldCookieSecret;
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
