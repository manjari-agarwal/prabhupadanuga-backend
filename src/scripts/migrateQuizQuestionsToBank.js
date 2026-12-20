// Run: node src/scripts/migrateQuizQuestionsToBank.js --dry-run  (then without --dry-run)
import 'dotenv/config';
import mongoose from 'mongoose';
import Quiz from '../models/Quiz.js';
import Master from '../models/QuestionBankMaster.js';
import Question from '../models/QuestionBank.js';
const dry=process.argv.includes('--dry-run');
if(!process.env.MONGODB_URI)throw Error('MONGODB_URI missing');
await mongoose.connect(process.env.MONGODB_URI);
let added=0,existing=0,linked=0;
try{
 for await(const quiz of Quiz.find().schemaLevelProjections(false).cursor()){
  const title=quiz.title.trim(),chapter='',topic='';
  const master=dry?await Master.findOne({title,chapter,topic}):await Master.findOneAndUpdate({title,chapter,topic},{$setOnInsert:{title,chapter,topic,description:'Imported from existing quizzes'}},{upsert:true,new:true});
  for(let i=0;i<quiz.questions.length;i++){
   const q=quiz.questions[i],sourceKey=`quiz:${quiz._id}:question:${q._id||i}`;
   const exists=await Question.findOne({sourceKey});if(exists){existing++;if(!dry&&!q.questionBankId){q.questionBankId=exists._id;linked++;}continue;}
   if(dry){added++;continue;}
   const created=await Question.findOneAndUpdate({sourceKey},{$setOnInsert:{master:master._id,text:q.text,type:q.type,options:q.options.map(o=>({id:o.id,text:o.text})),correctOptionIds:q.correctOptionIds?.length?q.correctOptionIds:[q.correctOptionId].filter(Boolean),marks:q.marks,explanation:q.explanation||'',sourceQuizIds:[String(quiz._id)]}},{upsert:true,new:true});
   added++;q.questionBankId=created._id;linked++;
  }
  if(!dry&&quiz.isModified('questions'))await quiz.save();
 }
 console.log(JSON.stringify({dryRun:dry,added,existing,linked},null,2));
}finally{await mongoose.disconnect();}
