const {StoryAudioError}=require('./core');
const {subjectFor}=require('./computeGateway');

function rolloutSubject(wx,env=process.env) {
  if(!/^wx[0-9A-Za-z_-]{1,80}$/.test(wx?.APPID||'') ||
    !/^[0-9A-Za-z_-]{1,128}$/.test(wx?.OPENID||'') ||
    wx.APPID!==env.SHIGUANG_AUDIO_CANARY_APP_ID)return false;
  return String(env.SHIGUANG_AUDIO_CANARY_SUBJECTS||'').split(',').some(subject=>subject.trim()===subjectFor(wx));
}

function assertLegacyAudioDispatch(wx,env=process.env) {
  if(rolloutSubject(wx,env))throw new StoryAudioError(
    'LEGACY_AUDIO_UPGRADE_REQUIRED','此账号的旧版声音制作已暂停，请升级后从书稿的章节朗读入口进入。已有任务仍可查询。'
  );
}

module.exports={rolloutSubject,assertLegacyAudioDispatch};
