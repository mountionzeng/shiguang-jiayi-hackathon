import { FamilyRoomState } from '../domain/biography';
import { cachedAccountScope } from './cloudRoomStorage';
import { BookPerson } from './storySharing';

interface Entry { storyId:string; familyId:string; title:string; people:BookPerson[]; isCopyView:boolean; scope:string|undefined; at:number }
let entry:Entry|undefined;
export function stageBookPeople(state:FamilyRoomState|undefined,storyId:string) {
  entry=undefined;
  const story=state?.stories?.find(item=>item.id===storyId && !item.deletedAt);
  if(!state || !story)return;
  if(story.sourcePolicyRequired===true) {
    const owner=state.members.find(member=>!member.deletedAt && member.role==='owner');
    const myName=owner?.name || '我';
    const people:BookPerson[]=[{
      id:'owner',
      name:myName,
      relation:'自己',
      avatarText:owner?.avatarText || Array.from(myName)[0] || '我',
      isOwner:true,
      bound:true,
      roleType:'author',
    }];
    const sourcePeople=Array.isArray(story.sourcePeople) ? story.sourcePeople : [];
    const author=sourcePeople.find(person=>person?.name && (person.roleType==='author' || person.relation==='原作者'));
    if(author?.name) {
      people.push({
        id:'source-owner',
        name:author.name,
        relation:'原作者',
        avatarText:author.avatarText || Array.from(author.name)[0] || '作',
        isOwner:false,
        bound:true,
        roleType:'author',
      });
    }
    let storyIndex=0;
    for(const person of sourcePeople) {
      if(!person?.name || person.roleType==='author' || person.relation==='原作者')continue;
      people.push({
        id:'source:'+storyIndex++,
        name:person.name,
        relation:person.relation || '故事人物',
        avatarText:person.avatarText || Array.from(person.name)[0] || '忆',
        isOwner:false,
        bound:false,
        roleType:'story',
      });
    }
    entry={storyId,familyId:story.familyId,title:story.bookTitle || story.title,people,isCopyView:true,scope:cachedAccountScope(),at:Date.now()};
    return;
  }
  const ids=new Set(story.protagonistMemberIds);
  if(story.legacy?.memberId)ids.add(story.legacy.memberId);
  for(const memory of state.contributions)if(!memory.deletedAt && story.memoryIds.includes(memory.id)) {
    ids.add(memory.authorMemberId);
    for(const id of memory.relatedMemberIds || [])ids.add(id);
  }
  const profiles=story.peopleProfiles || {};
  const people=state.members.filter(member=>!member.deletedAt && ids.has(member.id)).map(member=>{
    const override=profiles[member.id];
    const name=override?.name?.trim() || member.name;
    const relation=override?.relation?.trim() || member.relation;
    const avatarText=override?.avatarText?.trim() || member.avatarText || Array.from(name)[0] || '忆';
    return {
      id:member.id,
      name,
      relation,
      avatarText,
      isOwner:member.role==='owner',
    };
  });
  entry={storyId,familyId:story.familyId,title:story.title,people,isCopyView:false,scope:cachedAccountScope(),at:Date.now()};
}
export function takeBookPeople(storyId:string):Entry|undefined {
  const value=entry;entry=undefined;
  return value?.storyId===storyId && value.scope && value.scope===cachedAccountScope() && Date.now()-value.at<30_000?value:undefined;
}
