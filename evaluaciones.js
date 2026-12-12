// Funciones de evaluación del Aula Foguista.
// Requiere el cliente autenticado de Supabase declarado en index.html.
let currentAssessmentAttempt=null;
let currentAssessmentData=null;
let assessmentDraftTimer=null;
let assessmentTimerInterval=null;
let assessmentExpirySubmitting=false;

function assessmentSetStatus(id,message,isError=false){
 const el=document.getElementById(id);if(!el)return;
 el.textContent=message;el.classList.toggle('error',isError);
}
function assessmentInput(value,label,type='text'){
 const input=document.createElement('input');input.type=type;input.value=value??'';input.setAttribute('aria-label',label);return input;
}
function createAssessmentQuestionEditor(initial={}){
 const container=document.createElement('div');container.className='assessment-question-editor';
 const promptWrap=document.createElement('label');promptWrap.textContent='Enunciado';
 const prompt=document.createElement('textarea');prompt.className='forum-input';prompt.required=true;prompt.maxLength=2000;prompt.rows=2;prompt.placeholder='Escribe la pregunta';prompt.value=initial.prompt||'';promptWrap.append(prompt);
 const meta=document.createElement('div');meta.className='question-editor-meta';
 const typeWrap=document.createElement('label');typeWrap.textContent='Tipo';
 const type=document.createElement('select');type.className='auth-input';
 [['choice','Opción múltiple'],['written','Respuesta escrita']].forEach(([v,t])=>{const o=document.createElement('option');o.value=v;o.textContent=t;type.append(o)});
 type.value=initial.question_type||'choice';typeWrap.append(type);
 const pointsWrap=document.createElement('label');pointsWrap.textContent='Puntos';
 const points=assessmentInput(initial.points||1,'Puntos','number');points.min='0.1';points.max='1000';points.step='0.1';points.className='auth-input';pointsWrap.append(points);
 const remove=document.createElement('button');remove.type='button';remove.className='question-remove';remove.textContent='Quitar';remove.addEventListener('click',()=>container.remove());
 meta.append(typeWrap,pointsWrap,remove);
 const options=document.createElement('div');options.className='question-options';const optionInputs=[];
 for(let i=0;i<4;i++){const wrap=document.createElement('label');wrap.textContent='Opción '+(i+1);const input=assessmentInput(initial.options?.[i]||'','Opción '+(i+1));input.className='auth-input';input.maxLength=500;wrap.append(input);options.append(wrap);optionInputs.push(input)}
 const correctWrap=document.createElement('label');correctWrap.className='question-correct';correctWrap.textContent='Respuesta correcta';
 const correct=document.createElement('select');correct.className='auth-input';
 optionInputs.forEach((_,i)=>{const o=document.createElement('option');o.value=String(i);o.textContent='Opción '+(i+1);correct.append(o)});
 correct.value=String(initial.correct_option||0);correctWrap.append(correct);
 function toggle(){const choice=type.value==='choice';options.hidden=!choice;correctWrap.hidden=!choice}
 type.addEventListener('change',toggle);toggle();
 container.append(promptWrap,meta,options,correctWrap);
 container.getData=()=>({prompt:prompt.value.trim(),question_type:type.value,points:Number(points.value),options:optionInputs.map(x=>x.value.trim()),correct_option:Number(correct.value)});
 return container;
}
function addAssessmentQuestion(initial){document.getElementById('assessmentQuestionEditor').append(createAssessmentQuestionEditor(initial))}
function renderAssessmentPreview(){
 const student=document.getElementById('assessmentStudentView'),teacher=document.getElementById('assessmentTeacherView');
 if(!student||!teacher)return;
 const showTeacher=canManageAssessments&&sessionStorage.getItem('aula-assessment-view')==='teacher';
 student.hidden=showTeacher;teacher.hidden=!showTeacher;
 const toggle=document.getElementById('assessmentTeacherToggle');
 if(toggle){toggle.hidden=!canManageAssessments;toggle.textContent=showTeacher?'Vista alumno':'Vista docente';toggle.setAttribute('aria-pressed',String(showTeacher))}
 if(showTeacher){loadTeacherAssessmentList();loadAssessmentQueue()}else loadStudentAssessments();
}
document.querySelectorAll('[data-assessment-tab]').forEach(button=>button.addEventListener('click',()=>{
 const grade=button.dataset.assessmentTab==='grade';
 document.getElementById('assessmentManagePanel').hidden=grade;
 document.getElementById('assessmentGradePanel').hidden=!grade;
 document.querySelectorAll('[data-assessment-tab]').forEach(item=>item.classList.toggle('active',item===button));
 if(grade)loadAssessmentQueue();else if(button.dataset.assessmentTab==='manage')loadTeacherAssessmentList();
}));
document.getElementById('addAssessmentQuestion').addEventListener('click',()=>addAssessmentQuestion());
if(!document.getElementById('assessmentQuestionEditor').children.length)addAssessmentQuestion();

async function loadStudentAssessments(){
 const list=document.getElementById('studentAssessmentList'),empty=document.getElementById('studentAssessmentEmpty'),status=document.getElementById('assessmentSystemStatus');
 list.replaceChildren();empty.hidden=true;status.textContent='Cargando evaluaciones…';status.classList.remove('error');
 const {data:{session}}=await authClient.auth.getSession();
 const {data:assessments,error}=await authClient.from('course_assessments').select('id,module_title,title,instructions,max_attempts,time_limit_minutes,deadline_at,passing_percentage,status').in('status',['published','closed']).order('created_at',{ascending:false});
 if(error){status.textContent='Las evaluaciones todavía no están habilitadas en la base de datos. Contactá al equipo del aula.';status.classList.add('error');return}
 const {data:attempts,error:attemptError}=await authClient.from('course_assessment_attempts').select('id,assessment_id,attempt_number,status,started_at,submitted_at').eq('user_id',session.user.id).order('attempt_number',{ascending:false});
 if(attemptError){status.textContent='No pudimos cargar tus intentos de evaluación.';status.classList.add('error');return}
 const graded=(attempts||[]).filter(a=>a.status==='graded').map(a=>a.id),reviewsByAttempt=new Map();
 if(graded.length){const {data:reviews}=await authClient.from('course_assessment_reviews').select('attempt_id,total_score,max_score,teacher_feedback,graded_at').in('attempt_id',graded);for(const r of reviews||[])reviewsByAttempt.set(r.attempt_id,r)}
 status.textContent='';
 if(!assessments?.length){empty.hidden=false;return}
 for(const assessment of assessments){
  const own=(attempts||[]).filter(a=>a.assessment_id===assessment.id).sort((a,b)=>b.attempt_number-a.attempt_number),latest=own[0]||null;
  const card=document.createElement('article');card.className='assessment-card';const head=document.createElement('div');head.className='assessment-card-head';
  const titleWrap=document.createElement('div'),kicker=document.createElement('span');kicker.className='assessment-kicker';kicker.textContent=assessment.module_title;
  const title=document.createElement('h2');title.textContent=assessment.title;const instructions=document.createElement('p');instructions.textContent=assessment.instructions||'Evaluación del módulo.';
  titleWrap.append(kicker,title,instructions);const pill=document.createElement('span');pill.className='assessment-status';pill.textContent=latest?.status==='graded'?'Corregida':latest?.status==='submitted'?'En corrección':latest?.status==='in_progress'?'En curso':'Disponible';
  head.append(titleWrap,pill);card.append(head);
  const meta=document.createElement('div');meta.className='assessment-meta';const count=document.createElement('span');count.textContent=own.length+' de '+assessment.max_attempts+' intentos utilizados';meta.append(count);if(assessment.deadline_at){const deadline=document.createElement('span');deadline.textContent='Plazo: '+new Date(assessment.deadline_at).toLocaleString('es-UY',{dateStyle:'medium',timeStyle:'short'});meta.append(deadline)}if(Number(assessment.time_limit_minutes)>0){const limit=document.createElement('span');limit.textContent='Duración: '+assessment.time_limit_minutes+' min';meta.append(limit)}const pass=document.createElement('span');pass.textContent='Mínimo: '+assessment.passing_percentage+'%';meta.append(pass);card.append(meta);
  if(latest?.status==='graded'){
   const review=reviewsByAttempt.get(latest.id);
   if(review){
    const feedback=document.createElement('div');feedback.className='assessment-feedback';const score=document.createElement('strong');score.textContent='Tu puntaje: '+review.total_score+' / '+review.max_score;
    const comment=document.createElement('p');comment.textContent=review.teacher_feedback||'El docente no agregó un comentario general.';feedback.append(score,comment);
    const detail=document.createElement('button');detail.type='button';detail.className='assessment-mode-button';detail.textContent='Ver devolución por pregunta';const details=document.createElement('div');details.hidden=true;
    detail.addEventListener('click',async()=>{details.hidden=!details.hidden;detail.textContent=details.hidden?'Ver devolución por pregunta':'Ocultar devolución';if(!details.childElementCount&&!details.hidden){const {data:responses}=await authClient.from('course_assessment_responses').select('question_id,awarded_points,teacher_feedback,answer_text,selected_option').eq('attempt_id',latest.id);const {data:questions}=await authClient.from('course_assessment_questions').select('id,prompt,points,options').eq('assessment_id',assessment.id).order('position');for(const q of questions||[]){const r=(responses||[]).find(x=>x.question_id===q.id),item=document.createElement('div');item.className='assessment-feedback';const qTitle=document.createElement('strong');qTitle.textContent=q.prompt;const answer=document.createElement('p');answer.textContent='Tu respuesta: '+(r?.selected_option!==null&&r?.selected_option!==undefined?q.options[r.selected_option]:(r?.answer_text||''));const mark=document.createElement('p');mark.textContent='Puntaje: '+(r?.awarded_points||0)+' / '+q.points+(r?.teacher_feedback?' · '+r.teacher_feedback:'');item.append(qTitle,answer,mark);details.append(item)}}});
    card.append(feedback,detail,details)
   }
    if(own.length<assessment.max_attempts&&assessment.status==='published'&&(!assessment.deadline_at||new Date(assessment.deadline_at)>new Date())){const retry=document.createElement('button');retry.type='button';retry.className='assessment-mode-button';retry.textContent='Comenzar otro intento';retry.addEventListener('click',()=>beginAssessment(assessment,retry));card.append(retry)}
  }else if(latest?.status==='submitted'){const note=document.createElement('p');note.textContent='Tu entrega quedó enviada. El profesor te avisará cuando esté corregida.';card.append(note)}
  else{const start=document.createElement('button');start.type='button';start.className='button';start.textContent=latest?.status==='in_progress'?'Continuar evaluación':'Comenzar evaluación';const expired=assessment.deadline_at&&new Date(assessment.deadline_at)<=new Date();start.disabled=(own.length>=assessment.max_attempts&&!latest)||assessment.status!=='published'||Boolean(expired);if(expired){const closed=document.createElement('p');closed.textContent='El plazo de esta evaluación finalizó.';card.append(closed)}start.addEventListener('click',()=>beginAssessment(assessment,start));card.append(start)}
  list.append(card)
 }
}
async function beginAssessment(assessment,button){
 button.disabled=true;button.textContent='Preparando…';assessmentSetStatus('assessmentSystemStatus','');
 const {data:attemptId,error}=await authClient.rpc('start_course_assessment',{p_assessment_id:assessment.id});
 if(error||!attemptId){button.disabled=false;button.textContent='Comenzar evaluación';assessmentSetStatus('assessmentSystemStatus',error?.message||'No se pudo iniciar el intento.',true);return}
 const {data:attempt,error:attemptError}=await authClient.from('course_assessment_attempts').select('id,started_at,attempt_number').eq('id',attemptId).single();
 const {data:questions,error:qError}=await authClient.from('course_assessment_questions').select('id,position,prompt,question_type,options,points').eq('assessment_id',assessment.id).order('position');
 const {data:responses}=await authClient.from('course_assessment_responses').select('question_id,answer_text,selected_option').eq('attempt_id',attemptId);
 if(attemptError||qError||!questions?.length){assessmentSetStatus('assessmentSystemStatus','No pudimos abrir las preguntas. Intenta de nuevo.',true);button.disabled=false;return}
 currentAssessmentAttempt=attempt;currentAssessmentData={...assessment,questions,responses:responses||[]};
 document.getElementById('studentAssessmentList').hidden=true;document.getElementById('studentAssessmentEmpty').hidden=true;
 document.getElementById('assessmentTakingView').hidden=false;document.getElementById('takingAssessmentTitle').textContent=assessment.title;document.getElementById('takingAssessmentInstructions').textContent=assessment.instructions||'Responde todas las preguntas y envía la evaluación para su corrección.';
 const list=document.getElementById('assessmentQuestionList');list.replaceChildren();
 questions.forEach((q,i)=>{const box=document.createElement('article');box.className='assessment-question-card';const title=document.createElement('h3');title.textContent=(i+1)+'. '+q.prompt;const points=document.createElement('span');points.className='question-points';points.textContent=q.points+' puntos';box.append(title,points);const saved=(responses||[]).find(x=>x.question_id===q.id);
  if(q.question_type==='choice'){q.options.forEach((option,index)=>{const label=document.createElement('label'),input=document.createElement('input');input.type='radio';input.name='answer-'+q.id;input.value=String(index);input.checked=saved?.selected_option===index;const text=document.createElement('span');text.textContent=option;label.append(input,text);box.append(label)})}
  else{const textarea=document.createElement('textarea');textarea.className='forum-input';textarea.maxLength=5000;textarea.required=true;textarea.placeholder='Escribe tu respuesta';textarea.value=saved?.answer_text||'';textarea.dataset.questionId=q.id;box.append(textarea)}
  list.append(box)
 });
 assessmentSetStatus('assessmentDraftStatus',responses?.length?'Borrador recuperado.':'Las respuestas se guardan automáticamente.');
 const form=document.getElementById('assessmentResponseForm');form.dataset.attemptId=attemptId;form.addEventListener('input',scheduleAssessmentDraftSave,{once:true});form.addEventListener('change',scheduleAssessmentDraftSave,{once:true});
 startAssessmentTimer(assessment,attempt.started_at);
}
function assessmentDeadlineMs(assessment,startedAt){let end=Infinity;if(Number(assessment.time_limit_minutes)>0)end=Math.min(end,new Date(startedAt).getTime()+Number(assessment.time_limit_minutes)*60000);if(assessment.deadline_at)end=Math.min(end,new Date(assessment.deadline_at).getTime());return end}
function startAssessmentTimer(assessment,startedAt){
 clearInterval(assessmentTimerInterval);assessmentExpirySubmitting=false;const badge=document.getElementById('assessmentTimer'),end=assessmentDeadlineMs(assessment,startedAt);
 if(!Number.isFinite(end)){badge.hidden=true;return}
 badge.hidden=false;
 const tick=async()=>{const remain=end-Date.now();if(remain<=0){badge.textContent='Tiempo finalizado · enviando respuestas';await expireAssessmentAttempt();return}const sec=Math.ceil(remain/1000);badge.textContent='Tiempo restante: '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')};
 tick();assessmentTimerInterval=setInterval(tick,1000)
}
async function expireAssessmentAttempt(){
 if(assessmentExpirySubmitting||!currentAssessmentAttempt)return;assessmentExpirySubmitting=true;clearInterval(assessmentTimerInterval);clearTimeout(assessmentDraftTimer);
 await saveAssessmentDraft();
 const {error}=await authClient.rpc('submit_course_assessment',{p_attempt_id:currentAssessmentAttempt.id,p_responses:collectAssessmentResponses()});
 if(error){assessmentExpirySubmitting=false;assessmentSetStatus('assessmentDraftStatus',error.message||'Se agotó el tiempo, pero no se pudo enviar. Pulsa “Enviar para corrección”.',true);return}
 document.getElementById('assessmentTimer').hidden=true;currentAssessmentAttempt=null;currentAssessmentData=null;document.getElementById('assessmentTakingView').hidden=true;document.getElementById('studentAssessmentList').hidden=false;await loadStudentAssessments()
}
function collectAssessmentResponses(){return (currentAssessmentData?.questions||[]).map(q=>{const selected=document.querySelector('input[name="answer-'+q.id+'"]:checked'),written=document.querySelector('textarea[data-question-id="'+q.id+'"]');return {question_id:q.id,selected_option:selected?Number(selected.value):null,answer_text:written?.value.trim()||null}})}
function scheduleAssessmentDraftSave(){clearTimeout(assessmentDraftTimer);assessmentDraftTimer=setTimeout(saveAssessmentDraft,700)}
async function saveAssessmentDraft(){
 if(!currentAssessmentAttempt||!currentAssessmentData)return;
 const {error}=await authClient.rpc('save_course_assessment_progress',{p_attempt_id:currentAssessmentAttempt.id,p_responses:collectAssessmentResponses()});
 assessmentSetStatus('assessmentDraftStatus',error?'No se pudo guardar el borrador. Mantén esta página abierta.':'Borrador guardado.',Boolean(error));
 const form=document.getElementById('assessmentResponseForm');form.addEventListener('input',scheduleAssessmentDraftSave,{once:true});form.addEventListener('change',scheduleAssessmentDraftSave,{once:true});
}
document.getElementById('assessmentResponseForm').addEventListener('submit',async event=>{
 event.preventDefault();if(!currentAssessmentAttempt)return;
 const answers=collectAssessmentResponses(),expired=assessmentDeadlineMs(currentAssessmentData,currentAssessmentAttempt.started_at)<=Date.now(),missing=answers.some((a,i)=>currentAssessmentData.questions[i].question_type==='choice'?a.selected_option===null:!a.answer_text);
 if(missing&&!expired){assessmentSetStatus('assessmentDraftStatus','Completa todas las preguntas antes de enviar.',true);return}
 const button=document.getElementById('submitAssessmentButton');button.disabled=true;button.textContent='Enviando…';
 const {error}=await authClient.rpc('submit_course_assessment',{p_attempt_id:currentAssessmentAttempt.id,p_responses:answers});
 button.disabled=false;button.textContent='Enviar para corrección';
 if(error){assessmentSetStatus('assessmentDraftStatus',error.message||'No se pudo enviar la evaluación.',true);return}
 clearInterval(assessmentTimerInterval);document.getElementById('assessmentTimer').hidden=true;currentAssessmentAttempt=null;currentAssessmentData=null;document.getElementById('assessmentTakingView').hidden=true;document.getElementById('studentAssessmentList').hidden=false;await loadStudentAssessments();
});
document.getElementById('assessmentBackButton').addEventListener('click',async()=>{if(!window.confirm('El intento seguirá abierto. Podrás retomarlo desde Evaluaciones. ¿Volver al listado?'))return;clearInterval(assessmentTimerInterval);document.getElementById('assessmentTimer').hidden=true;document.getElementById('assessmentTakingView').hidden=true;document.getElementById('studentAssessmentList').hidden=false;await loadStudentAssessments()});

async function loadTeacherAssessmentList(){
 const list=document.getElementById('teacherAssessmentList'),status=document.getElementById('teacherAssessmentStatus');list.replaceChildren();status.textContent='Cargando…';status.classList.remove('error');
 const {data,error}=await authClient.from('course_assessments').select('id,module_title,title,max_attempts,time_limit_minutes,deadline_at,passing_percentage,status,created_at').order('created_at',{ascending:false});
 if(error){status.textContent='No se pudieron cargar evaluaciones. Revisa la configuración de Supabase.';status.classList.add('error');return}
 if(!data?.length){status.textContent='Todavía no hay evaluaciones. Puedes crear la primera aquí.';return}
 status.textContent='';
 for(const a of data){
  const card=document.createElement('article');card.className='assessment-card';
  const title=document.createElement('h3');title.textContent=a.title;
  const info=document.createElement('p');info.textContent=a.module_title+' · '+(a.status==='published'?'Publicada':a.status==='closed'?'Cerrada':'Borrador')+' · '+a.max_attempts+' intento(s) · '+(a.time_limit_minutes? a.time_limit_minutes+' min':'sin límite')+' · mínimo '+a.passing_percentage+'%'+(a.deadline_at?' · hasta '+new Date(a.deadline_at).toLocaleString('es-UY',{dateStyle:'short',timeStyle:'short'}):'');
  card.append(title,info);
  if(a.status==='published'){
   const close=document.createElement('button');close.type='button';close.className='assessment-mode-button';close.textContent='Cerrar evaluación';
   close.addEventListener('click',async()=>{
    close.disabled=true;const {error:updateError}=await authClient.from('course_assessments').update({status:'closed'}).eq('id',a.id).eq('status','published');
    if(updateError){close.disabled=false;status.textContent='No se pudo cerrar la evaluación.';status.classList.add('error');return}
    await loadTeacherAssessmentList();
   });
   card.append(close);
  }else if(a.status==='closed'){
   const remove=document.createElement('button');remove.type='button';remove.className='assessment-delete-button';remove.textContent='Eliminar evaluación';
   remove.addEventListener('click',async()=>{
    const confirmed=window.confirm('¿Eliminar definitivamente «'+a.title+'»? Se borrarán también los intentos, respuestas, correcciones y avisos asociados. Esta acción no se puede deshacer.');
    if(!confirmed)return;
    remove.disabled=true;remove.textContent='Eliminando…';status.textContent='';status.classList.remove('error');
    const {error:deleteError}=await authClient.rpc('delete_closed_course_assessment',{p_assessment_id:a.id});
    if(deleteError){remove.disabled=false;remove.textContent='Eliminar evaluación';status.textContent=deleteError.message||'No se pudo eliminar la evaluación.';status.classList.add('error');return}
    status.textContent='Evaluación eliminada junto con sus intentos y devoluciones.';
    await loadTeacherAssessmentList();
   });
   card.append(remove);
  }
  list.append(card);
 }
}
document.getElementById('createAssessmentForm').addEventListener('submit',async event=>{
 event.preventDefault();const button=document.getElementById('publishAssessmentButton'),status=document.getElementById('createAssessmentStatus'),title=document.getElementById('newAssessmentTitle').value.trim(),moduleTitle=document.getElementById('newAssessmentModule').value.trim(),instructions=document.getElementById('newAssessmentInstructions').value.trim();
 const questions=[...document.querySelectorAll('.assessment-question-editor')].map(el=>el.getData());
 if(!title||!moduleTitle||!questions.length||questions.some(q=>!q.prompt||!q.points||q.points<=0||(q.question_type==='choice'&&(q.options.some(x=>!x)||!q.options[q.correct_option])))){assessmentSetStatus('createAssessmentStatus','Revisa el título, el módulo y cada pregunta. Completa las cuatro opciones y marca la correcta.',true);return}
 const {data:{session}}=await authClient.auth.getSession();button.disabled=true;button.textContent='Publicando…';status.textContent='Guardando la evaluación…';status.classList.remove('error');
 const maxAttempts=Math.min(20,Math.max(1,Number(document.getElementById('newAssessmentMaxAttempts').value)||1)),timeLimit=Math.min(600,Math.max(0,Number(document.getElementById('newAssessmentTimeLimit').value)||0)),deadlineValue=document.getElementById('newAssessmentDeadline').value,deadlineAt=deadlineValue?new Date(deadlineValue).toISOString():null,passing=Math.min(100,Math.max(0,Number(document.getElementById('newAssessmentPassing').value)||0));
  const {data:assessment,error}=await authClient.from('course_assessments').insert({title,module_title:moduleTitle,instructions,max_attempts:maxAttempts,time_limit_minutes:timeLimit,deadline_at:deadlineAt,passing_percentage:passing,status:'draft',created_by:session.user.id}).select('id').single();
 if(error){button.disabled=false;button.textContent='Publicar evaluación';assessmentSetStatus('createAssessmentStatus','No se pudo crear la evaluación. Comprueba que el esquema esté aplicado.',true);return}
 let problem=false;for(let i=0;i<questions.length;i++){const q=questions[i];const {data:created,error:createError}=await authClient.from('course_assessment_questions').insert({assessment_id:assessment.id,position:i,prompt:q.prompt,question_type:q.question_type,options:q.question_type==='choice'?q.options:[],points:q.points}).select('id').single();if(createError||!created){problem=true;break}if(q.question_type==='choice'){const {error:keyError}=await authClient.from('course_assessment_answer_keys').insert({question_id:created.id,correct_option:q.correct_option});if(keyError){problem=true;break}}}
 if(!problem){const {error:publishError}=await authClient.from('course_assessments').update({status:'published'}).eq('id',assessment.id);problem=Boolean(publishError)}
 button.disabled=false;button.textContent='Publicar evaluación';
 if(problem){assessmentSetStatus('createAssessmentStatus','La evaluación quedó como borrador porque faltó guardar alguna pregunta. No se muestra al alumnado.',true);return}
 event.target.reset();document.getElementById('assessmentQuestionEditor').replaceChildren();addAssessmentQuestion();assessmentSetStatus('createAssessmentStatus','Evaluación publicada.');await loadTeacherAssessmentList();await loadStudentAssessments();
});
async function loadAssessmentQueue(){
 const queue=document.getElementById('assessmentQueue'),status=document.getElementById('assessmentQueueStatus');queue.replaceChildren();status.textContent='Buscando entregas…';status.classList.remove('error');const panel=document.getElementById('assessmentReview');panel.replaceChildren();
 const {data:attempts,error}=await authClient.from('course_assessment_attempts').select('id,assessment_id,student_name,student_email,attempt_number,submitted_at,status').eq('status','submitted').order('submitted_at',{ascending:true});
 if(error){status.textContent='No se pudieron cargar las entregas. Revisa que la base esté habilitada.';status.classList.add('error');return}
 if(!attempts?.length){status.textContent='No hay entregas pendientes de corrección.';return}
 const ids=[...new Set(attempts.map(a=>a.assessment_id))],{data:assessments}=await authClient.from('course_assessments').select('id,title,module_title').in('id',ids),map=new Map((assessments||[]).map(a=>[a.id,a]));
 status.textContent=attempts.length+' entrega(s) pendiente(s). La corrección solo se muestra al alumno correspondiente.';
 for(const attempt of attempts){const b=document.createElement('button');b.type='button';const strong=document.createElement('strong');strong.textContent=attempt.student_name||attempt.student_email;const small=document.createElement('small');const a=map.get(attempt.assessment_id);small.textContent=(a?.title||'Evaluación')+' · '+new Date(attempt.submitted_at).toLocaleString('es-UY',{dateStyle:'medium',timeStyle:'short'});b.append(strong,small);b.addEventListener('click',()=>openAssessmentForGrading(attempt,a,b));queue.append(b)}
}
async function openAssessmentForGrading(attempt,assessment,button){
 document.querySelectorAll('#assessmentQueue button').forEach(b=>b.classList.toggle('selected',b===button));const panel=document.getElementById('assessmentReview');panel.replaceChildren();const loading=document.createElement('p');loading.textContent='Cargando respuestas…';panel.append(loading);
 const [{data:questions,error:qError},{data:responses,error:rError}]=await Promise.all([authClient.from('course_assessment_questions').select('id,prompt,question_type,options,points').eq('assessment_id',attempt.assessment_id).order('position'),authClient.from('course_assessment_responses').select('id,question_id,answer_text,selected_option,awarded_points,teacher_feedback').eq('attempt_id',attempt.id)]);
 if(qError||rError){panel.replaceChildren();const msg=document.createElement('p');msg.textContent='No se pudieron cargar las respuestas de este alumno.';panel.append(msg);return}
 panel.replaceChildren();const heading=document.createElement('h3');heading.textContent=attempt.student_name||attempt.student_email;const subtitle=document.createElement('p');subtitle.textContent=(assessment?.title||'Evaluación')+' · intento '+attempt.attempt_number;panel.append(heading,subtitle);
 const form=document.createElement('form');form.className='assessment-grade-form';const gradeFields=[];
 for(const q of questions||[]){const r=(responses||[]).find(x=>x.question_id===q.id),box=document.createElement('article');box.className='assessment-feedback';const prompt=document.createElement('strong');prompt.textContent=q.prompt;const answer=document.createElement('p');answer.className='review-student-answer';answer.textContent=q.question_type==='choice'?'Respuesta del alumno: '+(q.options[r?.selected_option]||'Sin respuesta'):'Respuesta del alumno: '+(r?.answer_text||'Sin respuesta');const scoreLabel=document.createElement('label');scoreLabel.textContent='Puntaje · máximo '+q.points;const score=assessmentInput(r?.awarded_points||0,'Puntaje','number');score.min='0';score.max=String(q.points);score.step='0.1';scoreLabel.append(score);const feedbackLabel=document.createElement('label');feedbackLabel.textContent='Comentario para esta respuesta';const feedback=assessmentInput(r?.teacher_feedback||'','Comentario individual');feedback.maxLength=2000;feedbackLabel.append(feedback);box.append(prompt,answer,scoreLabel,feedbackLabel);form.append(box);gradeFields.push({question_id:q.id,score,feedback,max:Number(q.points)})}
 const overallLabel=document.createElement('label');overallLabel.textContent='Comentario general para este alumno';const overall=document.createElement('textarea');overall.className='forum-input';overall.rows=3;overall.maxLength=4000;overallLabel.append(overall);form.append(overallLabel);
 const save=document.createElement('button');save.type='submit';save.className='button';save.textContent='Guardar corrección y devolver al alumno';form.append(save);const privacy=document.createElement('p');privacy.className='assessment-grade-private';privacy.textContent='Esta devolución quedará visible únicamente para este alumno y el equipo docente.';form.append(privacy);
 form.addEventListener('submit',async event=>{event.preventDefault();if(gradeFields.some(x=>Number(x.score.value)<0||Number(x.score.value)>x.max)){assessmentSetStatus('assessmentQueueStatus','Un puntaje supera el máximo de su pregunta.',true);return}save.disabled=true;save.textContent='Guardando…';const grades=gradeFields.map(x=>({question_id:x.question_id,points:Number(x.score.value),feedback:x.feedback.value.trim()}));const {error}=await authClient.rpc('grade_course_assessment',{p_attempt_id:attempt.id,p_grades:grades,p_overall_feedback:overall.value.trim()});save.disabled=false;save.textContent='Guardar corrección y devolver al alumno';if(error){assessmentSetStatus('assessmentQueueStatus',error.message||'No se pudo guardar la corrección.',true);return}assessmentSetStatus('assessmentQueueStatus','Corrección guardada y entregada al alumno.');await loadAssessmentQueue()});
 panel.append(form)
}

