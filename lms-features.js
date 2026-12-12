// Funciones complementarias del Aula Foguista: estructura, accesos, seguimiento y certificado.
function lmsSetStatus(id,text,error=false){const el=document.getElementById(id);if(el){el.textContent=text;el.classList.toggle('error',error)}}
function lmsSlug(text){return text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')}
function lmsDate(value){if(!value)return 'Sin vencimiento';const d=new Date(value);return Number.isNaN(d.valueOf())?'Fecha inválida':d.toLocaleString('es-UY',{dateStyle:'medium',timeStyle:'short'})}
async function loadCourseModuleAdmin(){
 const list=document.getElementById('courseModuleList');if(!list||!authClient)return;
 list.replaceChildren();lmsSetStatus('courseModuleStatus','Cargando módulos…');
 const {data,error}=await authClient.from('course_modules').select('module_key,module_title,module_description,module_order').order('module_order').order('module_title');
 if(error){lmsSetStatus('courseModuleStatus','No se pudieron cargar los módulos. Aplica la migración nueva de Supabase.',true);return}
 if(!data?.length){lmsSetStatus('courseModuleStatus','Aún no hay módulos creados. Puedes crear el primero.');return}
 lmsSetStatus('courseModuleStatus','');
 for(const m of data){
  const row=document.createElement('div');row.className='module-admin-row';
  const titleLabel=document.createElement('label');titleLabel.textContent='Nombre';const title=document.createElement('input');title.className='auth-input';title.value=m.module_title;title.maxLength=160;titleLabel.append(title);
  const descLabel=document.createElement('label');descLabel.textContent='Descripción';const desc=document.createElement('input');desc.className='auth-input';desc.value=m.module_description||'';desc.maxLength=500;descLabel.append(desc);
  const orderLabel=document.createElement('label');orderLabel.textContent='Orden';const order=document.createElement('input');order.className='auth-input';order.type='number';order.min='0';order.value=m.module_order;orderLabel.append(order);
  const actions=document.createElement('div');actions.className='module-admin-actions';
  const save=document.createElement('button');save.type='button';save.className='admin-small-button';save.textContent='Guardar';
  save.addEventListener('click',async()=>{const nextKey=lmsSlug(title.value);if(!nextKey){lmsSetStatus('courseModuleStatus','Escribe un nombre de módulo válido.',true);return}save.disabled=true;const {error:saveError}=await authClient.rpc('rename_course_module',{p_old_key:m.module_key,p_new_key:nextKey,p_title:title.value.trim(),p_description:desc.value.trim(),p_order:Number(order.value)});save.disabled=false;if(saveError){lmsSetStatus('courseModuleStatus',saveError.message||'No se pudo guardar el módulo.',true);return}lmsSetStatus('courseModuleStatus','Módulo actualizado.');await loadCourseMaterials();await loadCourseModuleAdmin()});
  const remove=document.createElement('button');remove.type='button';remove.className='admin-small-button danger';remove.textContent='Eliminar';remove.addEventListener('click',async()=>{if(!window.confirm('¿Eliminar el módulo “'+m.module_title+'”? Solo se puede eliminar si no tiene materiales.'))return;remove.disabled=true;const {error:delError}=await authClient.rpc('delete_empty_course_module',{p_module_key:m.module_key});remove.disabled=false;if(delError){lmsSetStatus('courseModuleStatus',delError.message||'No se pudo eliminar el módulo.',true);return}await loadCourseMaterials();await loadCourseModuleAdmin()});
  actions.append(save,remove);row.append(titleLabel,descLabel,orderLabel,actions);list.append(row)
 }
}
document.getElementById('courseModuleForm')?.addEventListener('submit',async event=>{
 event.preventDefault();const title=document.getElementById('courseModuleTitle').value.trim(),key=lmsSlug(title),button=event.submitter; if(!key){lmsSetStatus('courseModuleStatus','Escribe un nombre de módulo válido.',true);return}
 if(button)button.disabled=true;
 const {error}=await authClient.from('course_modules').insert({module_key:key,module_title:title,module_description:document.getElementById('courseModuleDescription').value.trim(),module_order:Number(document.getElementById('courseModuleOrder').value)||0});
 if(button)button.disabled=false;
 if(error){lmsSetStatus('courseModuleStatus',error.message.includes('duplicate')?'Ya existe un módulo con ese nombre.':error.message||'No se pudo crear el módulo.',true);return}
 event.target.reset();document.getElementById('courseModuleOrder').value='1';lmsSetStatus('courseModuleStatus','Módulo creado.');await loadCourseMaterials();await loadCourseModuleAdmin()
});
async function loadCourseStudentOverview(){
 const list=document.getElementById('studentOverviewList');if(!list||!authClient)return;list.replaceChildren();lmsSetStatus('studentAccessStatus','Cargando alumnos…');
 const {data,error}=await authClient.rpc('list_course_student_overview');
 if(error){lmsSetStatus('studentAccessStatus','No se pudo cargar el listado. Aplica la migración nueva de Supabase.',true);return}
 lmsSetStatus('studentAccessStatus',data?.length?String(data.length)+' alumno(s) con acceso registrado.':'Todavía no hay accesos de alumnos.');
 for(const s of data||[]){
  const row=document.createElement('div');row.className='student-admin-row';
  const emailLabel=document.createElement('label');emailLabel.textContent='Correo';const email=document.createElement('input');email.className='auth-input';email.type='email';email.value=s.email;email.readOnly=true;emailLabel.append(email);
  const untilLabel=document.createElement('label');untilLabel.textContent='Acceso hasta';const until=document.createElement('input');until.className='auth-input';until.type='datetime-local';if(s.access_until){const dt=new Date(s.access_until);until.value=new Date(dt.getTime()-dt.getTimezoneOffset()*60000).toISOString().slice(0,16)}untilLabel.append(until);
  const stateLabel=document.createElement('label');stateLabel.textContent='Estado';const state=document.createElement('select');state.className='auth-input';[['true','Activo'],['false','Revocado']].forEach(([v,t])=>{const o=document.createElement('option');o.value=v;o.textContent=t;state.append(o)});state.value=String(s.active);stateLabel.append(state);
  const actions=document.createElement('div');actions.className='student-admin-actions';const save=document.createElement('button');save.type='button';save.className='admin-small-button';save.textContent='Guardar';save.addEventListener('click',async()=>{save.disabled=true;const {error:saveError}=await authClient.rpc('manage_course_access',{p_email:s.email,p_active:state.value==='true',p_access_until:until.value?new Date(until.value).toISOString():null});save.disabled=false;if(saveError){lmsSetStatus('studentAccessStatus',saveError.message||'No se pudo guardar el acceso.',true);return}lmsSetStatus('studentAccessStatus','Acceso actualizado.');await loadCourseStudentOverview()});actions.append(save);
  const progress=document.createElement('div');progress.className='student-progress-meta';progress.textContent=(s.active?'Activo':'Revocado')+' · vence: '+lmsDate(s.access_until)+' · avance: '+s.completed_materials+'/'+s.total_materials+' materiales ('+s.completion_percent+'%) · evaluaciones por corregir: '+s.pending_assessments;
  row.append(emailLabel,untilLabel,stateLabel,actions,progress);list.append(row)
 }
}
document.getElementById('studentAccessForm')?.addEventListener('submit',async event=>{
 event.preventDefault();const email=document.getElementById('studentAccessEmail').value.trim().toLowerCase(),until=document.getElementById('studentAccessUntil').value,button=document.getElementById('saveStudentAccess');button.disabled=true;lmsSetStatus('studentAccessStatus','Guardando acceso…');
 const {error}=await authClient.rpc('manage_course_access',{p_email:email,p_active:true,p_access_until:until?new Date(until).toISOString():null});button.disabled=false;
 if(error){lmsSetStatus('studentAccessStatus',error.message||'No se pudo guardar el acceso.',true);return}
 event.target.reset();lmsSetStatus('studentAccessStatus','Acceso habilitado. Recuerda crear o invitar la cuenta en Authentication de Supabase para que el alumno pueda iniciar sesión.');await loadCourseStudentOverview()
});
async function loadCertificateEligibility(){
 const status=document.getElementById('certificateEligibilityStatus'),list=document.getElementById('certificateRequirements'),button=document.getElementById('certificatePrintButton');if(!status||!authClient)return;
 button.hidden=true;list.replaceChildren();status.textContent='Comprobando requisitos…';status.classList.remove('error');
 if(canManageAssessments){status.textContent='Emisión pausada hasta confirmar el respaldo del certificado.';const note=document.createElement('p');note.className='certificate-requirement';note.textContent='Este apartado solo está disponible para el equipo docente mientras se define el tipo de certificado.';list.append(note);return}
 const {data:{session}}=await authClient.auth.getSession();if(!session?.user){status.textContent='Inicia sesión para consultar tu certificado.';return}
 const [{data:materials,error:me},{data:progress,error:pe},{data:assessments,error:ae},{data:attempts,error:ate}]=await Promise.all([
  authClient.from('course_materials').select('id,title').eq('active',true),
  authClient.from('course_progress').select('material_id').eq('user_id',session.user.id),
  authClient.from('course_assessments').select('id,title,passing_percentage,status').in('status',['published','closed']),
  authClient.from('course_assessment_attempts').select('id,assessment_id,attempt_number,status').eq('user_id',session.user.id).eq('status','graded')
 ]);
 if(me||pe||ae||ate){status.textContent='No se pudieron comprobar todos los requisitos. Asegúrate de aplicar la migración nueva.';status.classList.add('error');return}
 const done=new Set((progress||[]).map(p=>p.material_id));let eligible=(materials||[]).length>0;
 const heading=document.createElement('p');heading.className='certificate-requirement';heading.classList.toggle('done',(materials||[]).length>0&&(materials||[]).every(m=>done.has(m.id)));heading.textContent=(materials||[]).length?'Materiales completados: '+(materials||[]).filter(m=>done.has(m.id)).length+' de '+(materials||[]).length:'Aún no hay materiales publicados';list.append(heading);if(!(materials||[]).length||(materials||[]).some(m=>!done.has(m.id)))eligible=false;
 const graded=attempts||[],assessmentIdsByAttempt=new Map(graded.map(a=>[a.id,a.assessment_id])),reviewIds=graded.map(a=>a.id),reviewsByAssessment=new Map();if(reviewIds.length){const {data}=await authClient.from('course_assessment_reviews').select('attempt_id,total_score,max_score').in('attempt_id',reviewIds);for(const r of data||[]){const assessId=assessmentIdsByAttempt.get(r.attempt_id);if(!assessId)continue;const pct=Number(r.max_score)>0?100*Number(r.total_score)/Number(r.max_score):null;if(pct!==null&&pct>=Number((assessments||[]).find(x=>x.id===assessId)?.passing_percentage??70))reviewsByAssessment.set(assessId,Math.max(reviewsByAssessment.get(assessId)||0,pct))}}
 for(const a of assessments||[]){const pct=reviewsByAssessment.get(a.id)??null,passed=pct!==null;const line=document.createElement('p');line.className='certificate-requirement';line.classList.toggle('done',passed);line.textContent=a.title+': '+(passed?'aprobada ('+Math.round(pct)+'%)':attempt?'requiere '+a.passing_percentage+'% mínimo':'pendiente de completar y aprobar');list.append(line);if(!passed)eligible=false}
 status.textContent=eligible?'¡Felicitaciones! Cumpliste los requisitos del curso.':'Completa los requisitos pendientes para habilitar el certificado.';
 if(eligible){button.hidden=false;button.onclick=()=>{const name=session.user.user_metadata?.full_name||session.user.user_metadata?.name||(session.user.email||'Alumno').split('@')[0];document.getElementById('certificateStudentName').textContent=name;document.getElementById('certificateDate').textContent=new Date().toLocaleDateString('es-UY',{year:'numeric',month:'long',day:'numeric'});window.print()}}
}
document.querySelectorAll('[data-assessment-tab]').forEach(button=>button.addEventListener('click',()=>{
 const map={manage:'assessmentManagePanel',grade:'assessmentGradePanel',students:'assessmentStudentsPanel',modules:'assessmentModulesPanel'};
 for(const [key,id] of Object.entries(map))document.getElementById(id).hidden=button.dataset.assessmentTab!==key;
 document.querySelectorAll('[data-assessment-tab]').forEach(tab=>tab.classList.toggle('active',tab===button));
 if(button.dataset.assessmentTab==='students')loadCourseStudentOverview();
 if(button.dataset.assessmentTab==='modules')loadCourseModuleAdmin();
}));
