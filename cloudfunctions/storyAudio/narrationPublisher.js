const crypto=require('node:crypto');
const {concatWav,inspectWav}=require('./wav');

const MAX_SEGMENT_BYTES=20*1024*1024;
const MAX_WORK_BYTES=50*1024*1024;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const failure=(code,message)=>Object.assign(new Error(message),{code});
const missingObject=error=>[404,'404'].includes(error?.statusCode)||
  ['NoSuchKey','STORAGE_FILE_NONEXIST','STORAGE_FILE_NOT_EXIST'].some(code=>[error?.code,error?.errCode].includes(code));

function inspectWork(audio) {
  const inspection=inspectWav(audio);
  if(inspection.sampleRate!==16000||inspection.channels!==1||inspection.bitsPerSample!==16)
    throw failure('TTS_WORK_INVALID','有声作品格式无效');
  return inspection;
}

function createNarrationPublisher({storage}) {
  if(!storage||typeof storage.readFile!=='function'||typeof storage.write!=='function'||
      typeof storage.fileReference!=='function')throw new Error('NARRATION_PUBLISHER_CONFIG_REQUIRED');

  async function prepare({operation,segments}) {
    const ordered=[...segments].sort((left,right)=>left.index-right.index);
    if(!ordered.length||ordered.some(segment=>typeof segment.fileID!=='string'||!segment.fileID.startsWith('cloud://')))
      throw failure('TTS_SEGMENT_OBJECT_MISSING','朗读片段缺少保存记录，需核对原任务');
    const buffers=[];
    let total=0;
    for(const segment of ordered){
      let buffer;
      try{buffer=await storage.readFile(segment.fileID,{maxBytes:MAX_SEGMENT_BYTES});}
      catch(error){
        if(missingObject(error))throw failure('TTS_SEGMENT_OBJECT_MISSING','已结算朗读片段未找到，需核对原任务');
        if(error?.code==='FILE_TOO_LARGE')throw failure('TTS_WORK_INVALID','已保存朗读片段未通过大小校验');
        throw failure('TTS_SEGMENT_READ_RETRY','暂时无法读取已保存朗读片段，将重试成品准备');
      }
      if(segment.audioDigest&&hash(buffer)!==segment.audioDigest)
        throw failure('TTS_WORK_INVALID','已保存朗读片段未通过完整性校验');
      total+=buffer.length;
      if(total>MAX_WORK_BYTES)throw failure('TTS_WORK_TOO_LARGE','有声作品过大');
      buffers.push(buffer);
    }
    let audio;
    try{audio=concatWav(buffers);inspectWork(audio);}
    catch{throw failure('TTS_WORK_INVALID','有声作品格式无效');}
    const family=hash(operation.familyId).slice(0,24);
    const key=hash(`${operation.id}:${operation.generation}:${operation.snapshot.digest}:${JSON.stringify(operation.voice)}`).slice(0,40);
    const namespace=operation.id.startsWith('canary_')?'story-audio-canary':'story-audio';
    const path=`${namespace}/works/${family}/${key}.wav`;
    return {path,audio,receipt:{fileID:storage.fileReference(ordered[0].fileID,path),digest:hash(audio)}};
  }

  function describe({operation,narration},fileID,audio) {
    const inspection=inspectWork(audio);
    return {fileID,bytes:inspection.bytes,format:'wav',text:operation.snapshot.text,
      durationMs:inspection.durationMs,timeline:narration.timeline,synchronized:narration.synchronized===true};
  }

  return {
    prepare,
    async publish(input,prepared) {
      const written=await storage.write(prepared.path,prepared.audio,{contentType:'audio/wav',private:true});
      if(written?.fileID!==prepared.receipt.fileID)
        throw failure('TTS_WORK_STORE_FAILED','有声作品未返回可核验的保存回执');
      return describe(input,written.fileID,prepared.audio);
    },
    async recover(input) {
      // Old rows contain the timestamp only. Rebuild their expected digest
      // from the paid segments, but never write when a send may have occurred.
      const receipt=input.operation.publicationReceipt||(await prepare(input)).receipt;
      let existing;
      try{existing=await storage.readFile(receipt.fileID,{maxBytes:MAX_WORK_BYTES});}
      catch(error){
        if(missingObject(error))return undefined;
        if(error?.code==='FILE_TOO_LARGE')throw failure('TTS_WORK_INVALID','已保存有声作品未通过大小校验');
        throw failure('TTS_WORK_READ_RETRY','暂时无法核对有声作品，将继续查询原文件');
      }
      if(hash(existing)!==receipt.digest)throw failure('TTS_WORK_INVALID','有声作品校验失败，需核对原任务');
      return describe(input,receipt.fileID,existing);
    },
  };
}

module.exports={createNarrationPublisher};
