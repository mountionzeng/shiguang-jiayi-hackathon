// 网页上已开始协作、本地没有邀请记录的人，在小程序「人物」里也能按文字那套形式管理。
//
// 身份边界：relationId 只由云函数从「服务端签发的 storyId + 可信派生的 peerSubject」
// 算出，客户端只能拿它当句柄；每次操作都重新读一遍网页协作者名单，按 relationId 反查
// 出当前的 peerSubject。绝不按姓名、头像、书名或邮箱猜账号，也绝不透出网页侧身份原文。
//
// 意图边界：改权/撤权都要带回打开详情时看到的网页 grantVersion，与当前水位不一致就拒绝，
// 防止一个过期请求把已经撤销或缩小的权限恢复回来。

const { assertSpaceOwner } = require('./identity');
const { createCanaryGate, isRolledOut } = require('./rollout');
const { webCollaboratorDetail, webCollaboratorSetAccess, webCollaboratorRevoke } = require('./peopleCollaboration');

const WEB_STORY_REF = /^story-web-[1-9]\d{0,14}-[a-f0-9]{32}$/;
const RELATION_ID = /^[a-f0-9]{64}$/;

function reply(ok, extra) { return { ok, ...extra }; }

function webCollaboratorService(repo, options = {}) {
  const canary = createCanaryGate(options.sharedReadFamilyIds, options.publicRollout === true);
  return async (ctx, input) => {
    // 只有这本书的主笔能改别人权限；身份每次都由云端重算，不信任调用方传来的 owner。
    await assertSpaceOwner(repo, ctx);
    if (!await isRolledOut(repo, canary, ctx.familyId))
      return reply(false, { code: 'STORY_ACCESS_DISABLED', reason: '章节权限需要更新云端服务后才能使用。' });
    if (typeof options.inspectCollaboration !== 'function' || typeof options.syncCollaboration !== 'function' ||
        typeof options.revokeCollaboration !== 'function' || !options.bootstrapAppId)
      return reply(false, { code: 'STORY_ACCESS_NOT_READY', reason: '网页协作尚未接通，暂时只能查看。' });

    const storyId = String(input.storyId || '');
    const relationId = String(input.relationId || '');
    const op = String(input.op || '');
    if (!WEB_STORY_REF.test(storyId)) return reply(false, { code: 'STORY_FORBIDDEN', reason: '请从网页作品的人物入口打开。' });
    if (!RELATION_ID.test(relationId)) return reply(false, { code: 'STORY_FORBIDDEN', reason: '这条协作关系无法核对，请刷新人物名单。' });

    const family = await repo.get('families', ctx.familyId);
    const ownerOpenid = family?._openid;
    if (typeof ownerOpenid !== 'string' || !ownerOpenid)
      return reply(false, { code: 'STORY_ACCESS_NOT_READY', reason: '主人微信身份尚未绑定，暂时不能同步到网页。' });

    if (op === 'detail') return webCollaboratorDetail(options, storyId, relationId, ownerOpenid);
    if (op === 'setAccess') return webCollaboratorSetAccess(options, storyId, relationId, ownerOpenid, input);
    if (op === 'revoke') return webCollaboratorRevoke(options, storyId, relationId, ownerOpenid, input);
    return reply(false, { code: 'STORY_FORBIDDEN', reason: '不支持的操作。' });
  };
}

module.exports = { webCollaboratorService };
