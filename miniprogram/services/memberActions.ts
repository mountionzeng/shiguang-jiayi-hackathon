import { FamilyMember, FamilyRoomState } from "../domain/biography";
import { deleteMemberRemoteFirst } from "./roomRepository";

function deleteMessage(member: FamilyMember): string {
  if (member.kind === "person") {
    return `会把「${member.name}」从记忆之家的通讯录及记忆的「涉及的人」「谁可以看」里去掉，记忆本身不删；ta 会放进「最近删除」，恢复后这些需要重新设置。不会自动撤销已授予单本故事书的阅读或共创权限，如需停读请到对应书的「人物」页移除。`;
  }
  return `「${member.name}」的书稿和所有版本会放进「最近删除」，不再显示，随时可以恢复。书里用到的记忆都还在记忆库里，其他书照样能用。不会自动撤销已授予单本故事书的阅读或共创权限，如需停读请到对应书的「人物」页移除。`;
}

/**
 * Asks in plain words, then soft-deletes. Resolves to the new state, or undefined when
 * the user cancels or the delete fails (the failure is shown; retrying is safe).
 */
export function deleteMemberWithConfirm(
  member: FamilyMember,
  _state: FamilyRoomState,
  options: { view?: "home" } = {},
): Promise<FamilyRoomState | undefined> {
  return new Promise((resolve) => wx.showModal({
    title: `删除「${member.name}」？`,
    content: deleteMessage(member),
    confirmText: "删除",
    confirmColor: "#c75245",
    success: async (result) => {
      if (!result.confirm) { resolve(undefined); return; }
      wx.showLoading({ title: "正在删除", mask: true });
      try {
        const next = await deleteMemberRemoteFirst(member.id, options);
        wx.hideLoading();
        wx.showToast({ title: "已放进最近删除", icon: "none" });
        resolve(next);
      } catch (error) {
        wx.hideLoading();
        wx.showToast({ title: error instanceof Error ? error.message : "删除没有完成，请重试", icon: "none" });
        resolve(undefined);
      }
    },
    fail: () => resolve(undefined),
  }));
}
