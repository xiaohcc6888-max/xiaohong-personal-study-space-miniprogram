"""Isolated contract tests; never drops or writes the configured production database."""
import os
import tempfile
import unittest
import uuid
import warnings
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx

temp=tempfile.TemporaryDirectory()
os.environ["DATABASE_URL"]="sqlite:///"+str(Path(temp.name)/"test.db").replace("\\","/")
import main
from database import engine, Session
from fastapi.testclient import TestClient
from cache import UserCache
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent/"scripts"))
import ocr_schedule
from schedule_parser import (
    clean_name,
    parse_text,
    strip_class_prefixes,
    strip_decorations,
    strip_detail_suffix,
    strip_period_and_weeks,
)


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.limit=patch.object(main.cache,"rate_allowed",return_value=True);self.limit.start()
        self.a=TestClient(main.app);self.b=TestClient(main.app)
        self.name="u"+uuid.uuid4().hex[:14]
        for c,n in [(self.a,self.name),(self.b,self.name+"b")]:
            r=c.post('/api/auth/sign-up/email',json={'username':n,'password':'test-password-123'})
            self.assertEqual(r.status_code,200,r.text)

    def tearDown(self):self.limit.stop()

    def test_auth_compatible_and_isolated(self):
        self.assertEqual(TestClient(main.app).get('/api/schedule').status_code,401)
        me=self.a.get('/api/auth/get-session').json()
        self.assertEqual(me['user']['username'],self.name)
        self.assertNotIn('password',me['user'])
        token=me['session']['token']
        bearer=TestClient(main.app)
        self.assertEqual(bearer.get('/api/schedule',headers={'Authorization':'Bearer '+token}).status_code,200)
        self.a.post('/api/auth/sign-out')
        self.assertIsNone(self.a.get('/api/auth/get-session').json())
        self.assertEqual(bearer.get('/api/schedule',headers={'Authorization':'Bearer '+token}).status_code,401)
        self.assertEqual(self.a.post('/api/auth/sign-in/username',json={'username':self.name,'password':'test-password-123'}).status_code,200)

    def test_schedule_cache_invalidation_and_ownership(self):
        self.assertEqual(self.a.get('/api/schedule').json()['courses'],[])
        data={'weekday':1,'courseName':'高等数学','period':'第1-2节','startTime':'08:05','endTime':'09:35'}
        r=self.a.post('/api/schedule',json=data);self.assertEqual(r.status_code,201,r.text)
        key=r.json()['course']['id']
        self.assertEqual(len(self.a.get('/api/schedule').json()['courses']),1)
        self.assertEqual(self.b.get('/api/schedule').json()['courses'],[])
        self.assertEqual(self.b.delete('/api/schedule/'+key).status_code,404)
        self.assertEqual(self.a.delete('/api/schedule/'+key).status_code,200)
        self.assertEqual(self.a.get('/api/schedule').json()['courses'],[])

    def test_schedule_rejects_placeholder_course_names(self):
        data={'weekday':1,'courseName':'第节','period':'第1-2节','startTime':'08:05','endTime':'09:35'}
        self.assertEqual(self.a.post('/api/schedule',json=data).status_code,422)
        data['courseName']='节周校区仓前场地恕园号楼教师陈明华教学'
        self.assertEqual(self.a.post('/api/schedule',json=data).status_code,422)
        self.assertEqual(self.a.get('/api/schedule').json()['courses'],[])

    def test_plan_document_and_tasks(self):
        self.a.get('/api/plans')
        r=self.a.post('/api/plans',json={'name':'复习计划','document':'# 复习\n## 任务安排\n- [ ] 理解极限\n- [x] 完成例题\n'})
        self.assertEqual(r.status_code,201,r.text);key=r.json()['plan']['id']
        tasks=self.a.get(f'/api/plans/{key}/tasks').json()['tasks']
        self.assertEqual(len(tasks),2)
        self.assertEqual(len(self.a.get('/api/plans').json()['plans']),1)
        self.assertEqual(self.b.get('/api/plans/'+key).status_code,404)
        task=next(t for t in tasks if t['title']=='理解极限')
        self.assertEqual(self.a.patch(f'/api/plans/{key}/tasks',json={'taskId':task['id'],'status':'done'}).status_code,200)
        self.assertEqual(self.a.get('/api/plans').json()['plans'][0]['completedTasks'],2)
        document=self.a.get('/api/plans/'+key).json()['document']
        self.assertIn('- [x] 理解极限',document)
        self.assertEqual(self.a.patch('/api/plans/'+key,json={'document':document+'\n## 学习笔记\n追加笔记\n'}).status_code,200)
        self.assertEqual(self.a.get('/api/plans').json()['plans'][0]['completedTasks'],2)
        self.assertEqual(self.a.patch(f'/api/plans/{key}/tasks',json={'taskId':task['id'],'title':'理解连续性','status':'pending'}).status_code,200)
        document=self.a.get('/api/plans/'+key).json()['document']
        self.assertIn('- [ ] 理解连续性',document)
        self.assertFalse(self.a.get(f'/api/plans/{key}/tasks').json()['stale'])
        self.assertEqual(self.b.patch('/api/plans/'+key,json={'name':'wrong'}).status_code,404)
        self.assertEqual(self.a.delete('/api/plans/'+key).status_code,200)

    def test_ai_context_includes_time_tomorrow_and_schedule(self):
        today=main.beijing_now().isoweekday();tomorrow=today%7+1
        for weekday,name,period,start,end in [(today,'今日课程','第1-2节','08:05','09:35'),(tomorrow,'明日课程','第3-4节','10:15','11:45')]:
            r=self.a.post('/api/schedule',json={'weekday':weekday,'courseName':name,'period':period,'startTime':start,'endTime':end})
            self.assertEqual(r.status_code,201,r.text)
        r=self.a.post('/api/plans',json={'name':'上下文测试','document':'# 上下文测试\n## 任务安排\n- [ ] 未完成任务\n'})
        self.assertEqual(r.status_code,201,r.text)
        user_id=self.a.get('/api/auth/get-session').json()['user']['id']
        with Session() as session:
            snapshot=main.study_snapshot(session,user_id,include_week=True)
        self.assertIn('当前时间（北京时间）',snapshot)
        self.assertIn('明天（',snapshot)
        self.assertIn('日期使用规则',snapshot)
        self.assertIn('今日课程',snapshot)
        self.assertIn('明日课程',snapshot)
        self.assertIn('未完成任务',snapshot)
        prompt=main.ai_system_prompt('plan',snapshot,'# 上下文测试\n## 任务安排\n- [ ] 旧任务')
        self.assertIn('计划文档工作室',prompt)
        self.assertIn('## 任务安排',prompt)
        self.assertIn('18:00 之后',prompt)

    def test_task_sync_removes_deleted_renamed_and_preserves_without_section(self):
        document='# 复习计划\n\n## 任务安排\n- [ ] 线性代数\n- [x] 概率论\n'
        r=self.a.post('/api/plans',json={'name':'任务同步','document':document})
        self.assertEqual(r.status_code,201,r.text);key=r.json()['plan']['id']
        self.assertEqual({t['title'] for t in self.a.get(f'/api/plans/{key}/tasks').json()['tasks']},{'线性代数','概率论'})
        document=document.replace('- [x] 概率论\n','')
        self.assertEqual(self.a.patch(f'/api/plans/{key}',json={'document':document}).status_code,200)
        self.assertEqual({t['title'] for t in self.a.get(f'/api/plans/{key}/tasks').json()['tasks']},{'线性代数'})
        document=document.replace('线性代数','高等代数')
        self.assertEqual(self.a.patch(f'/api/plans/{key}',json={'document':document}).status_code,200)
        self.assertEqual({t['title'] for t in self.a.get(f'/api/plans/{key}/tasks').json()['tasks']},{'高等代数'})
        self.assertEqual(self.a.patch(f'/api/plans/{key}',json={'document':'# 复习计划\n\n## 学习记录\n这次只修改正文。\n'}).status_code,200)
        self.assertEqual({t['title'] for t in self.a.get(f'/api/plans/{key}/tasks').json()['tasks']},{'高等代数'})

    def test_task_sync_merges_duplicate_titles(self):
        r=self.a.post('/api/plans',json={'name':'重复任务','document':'# 计划\n## 任务安排\n- [ ] 重复任务\n'})
        self.assertEqual(r.status_code,201,r.text);plan=r.json()['plan'];key=plan['id']
        with Session() as session:
            main.create(session,'PlanTask',{'userId':plan['userId'],'planId':key,'title':'  重复任务  ','status':'done'})
            session.commit()
        self.assertEqual(len(self.a.get(f'/api/plans/{key}/tasks').json()['tasks']),2)
        self.assertEqual(self.a.post(f'/api/plans/{key}/tasks').json()['deleted'],1)
        tasks=self.a.get(f'/api/plans/{key}/tasks').json()['tasks']
        self.assertEqual(len(tasks),1);self.assertEqual(tasks[0]['status'],'pending')

    def test_task_sync_accepts_week_subheadings(self):
        document=(
            '# 分周计划\n\n## 任务安排\n\n### 第 1 周\n'
            '- [ ] 阅读教材第一章\n'
            '- [ ] 完成基础练习\n\n'
            '### 第 2 周\n'
            '- [ ] 完成综合复习\n\n'
            '## 备注\n- [ ] 这不是任务区的任务\n'
        )
        r=self.a.post('/api/plans',json={'name':'分周计划','document':document})
        self.assertEqual(r.status_code,201,r.text);key=r.json()['plan']['id']
        tasks=self.a.get(f'/api/plans/{key}/tasks').json()['tasks']
        self.assertEqual({task['title'] for task in tasks},{'阅读教材第一章','完成基础练习','完成综合复习'})

    def test_document_optimistic_concurrency(self):
        doc=self.a.post('/api/documents',json={'title':'并发文档','content':'初始内容'}).json()['document']
        url=f"/api/documents/{doc['id']}";base=doc['updatedAt']
        first=self.a.patch(url,json={'content':'第一窗口','baseUpdatedAt':base})
        self.assertEqual(first.status_code,200,first.text)
        latest=first.json()['document']['updatedAt'];self.assertNotEqual(latest,base)
        stale=self.a.patch(url,json={'content':'旧窗口覆盖','baseUpdatedAt':base})
        self.assertEqual(stale.status_code,409,stale.text);self.assertIn('内容已在其他窗口更新',stale.json()['message'])
        self.assertEqual(self.a.get(url).json()['document']['content'],'第一窗口')
        saved=self.a.patch(url,json={'content':'第二窗口','baseUpdatedAt':latest})
        self.assertEqual(saved.status_code,200,saved.text)
        self.assertEqual(self.a.get(url).json()['document']['content'],'第二窗口')
        self.assertEqual(self.a.patch(url,json={'content':'兼容旧客户端'}).status_code,200)

    def test_plan_optimistic_concurrency_and_final_timestamp(self):
        plan=self.a.post('/api/plans',json={'name':'并发计划'}).json()['plan'];url=f"/api/plans/{plan['id']}";base=plan['updatedAt']
        first=self.a.patch(url,json={'name':'第一窗口','baseUpdatedAt':base})
        self.assertEqual(first.status_code,200,first.text)
        latest=first.json()['updatedAt'];self.assertNotEqual(latest,base)
        stale=self.a.patch(url,json={'name':'旧窗口','baseUpdatedAt':base})
        self.assertEqual(stale.status_code,409,stale.text);self.assertIn('内容已在其他窗口更新',stale.json()['message'])
        self.assertEqual(self.a.get(url).json()['name'],'第一窗口')
        document='# 并发计划\n\n## 任务安排\n- [ ] 同步任务\n'
        saved=self.a.patch(url,json={'document':document,'baseUpdatedAt':latest})
        self.assertEqual(saved.status_code,200,saved.text)
        final=saved.json()['updatedAt'];self.assertNotEqual(final,latest)
        self.assertEqual({t['title'] for t in self.a.get(f'/api/plans/{plan["id"]}/tasks').json()['tasks']},{'同步任务'})
        self.assertEqual(self.a.patch(url,json={'name':'过期保存','baseUpdatedAt':latest}).status_code,409)
        renamed=self.a.patch(url,json={'name':'最终名称','baseUpdatedAt':final})
        self.assertEqual(renamed.status_code,200,renamed.text);self.assertEqual(renamed.json()['name'],'最终名称')

    def test_documents_todos_focus(self):
        doc=self.a.post('/api/documents',json={'title':'学习记录','content':'正文'}).json()['document']
        self.assertEqual(self.b.patch('/api/documents/'+doc['id'],json={'content':'wrong'}).status_code,404)
        self.assertEqual(self.a.patch('/api/documents/'+doc['id'],json={'content':'更新正文'}).status_code,200)
        self.assertEqual(self.a.get('/api/documents/'+doc['id']).json()['document']['content'],'更新正文')
        todo=self.a.post('/api/todos',json={'title':'练习'}).json()['todo']
        self.assertEqual(self.a.patch('/api/todos/'+todo['id'],json={'completed':True}).json()['todo']['completed'],True)
        data={'sessionId':'focus-'+uuid.uuid4().hex,'durationMinutes':25}
        first=self.a.post('/api/focus/sessions',json=data);self.assertEqual(first.status_code,200,first.text)
        second=self.a.post('/api/focus/sessions',json=data)
        self.assertTrue(second.json()['duplicate'])
        self.assertEqual(len(self.a.get('/api/views/statistics').json()['focusRecords']),1)
        self.assertEqual(self.a.post('/api/ai',json={'messages':[]}).status_code,400)

    def test_companion_conversation_can_be_ended(self):
        conversation=self.a.post('/api/conversations',json={'title':'学习伙伴临时对话'}).json()['conversation']
        key=conversation['id']
        with Session() as session:
            main.create(session,'ConversationMessage',{'conversationId':key,'role':'user','content':'今天先做什么？'})
            session.commit()
        self.assertEqual(len(self.a.get(f'/api/conversations/{key}').json()['messages']),1)
        self.assertEqual(self.b.delete('/api/conversations',params={'id':key}).status_code,404)
        self.assertEqual(self.a.delete('/api/conversations',params={'id':key}).status_code,200)
        self.assertEqual(self.a.get(f'/api/conversations/{key}').status_code,404)
        with Session() as session:
            self.assertEqual(session.query(main.tables['ConversationMessage']).filter_by(conversationId=key).count(),0)

    def test_method_override_patch_for_miniprogram(self):
        # WeChat wx.request does not support PATCH natively; POST + X-HTTP-Method-Override: PATCH must route cleanly.
        todo=self.a.post('/api/todos',json={'title':'小程序兼容测试'}).json()['todo']
        patched_todo=self.a.post(f"/api/todos/{todo['id']}",json={'completed':True},headers={'X-HTTP-Method-Override':'PATCH'})
        self.assertEqual(patched_todo.status_code,200,patched_todo.text)
        self.assertTrue(patched_todo.json()['todo']['completed'])

        plan=self.a.post('/api/plans',json={'name':'兼容计划','document':'# 兼容计划\n## 任务安排\n- [ ] 任务A\n'}).json()['plan']
        tasks=self.a.get(f"/api/plans/{plan['id']}/tasks").json()['tasks']
        patched_task=self.a.post(f"/api/plans/{plan['id']}/tasks",json={'taskId':tasks[0]['id'],'status':'done'},headers={'X-HTTP-Method-Override':'PATCH'})
        self.assertEqual(patched_task.status_code,200,patched_task.text)
        self.assertEqual(patched_task.json()['status'],'done')

        patched_plan=self.a.post(f"/api/plans/{plan['id']}",json={'status':'paused'},headers={'X-HTTP-Method-Override':'PATCH'})
        self.assertEqual(patched_plan.status_code,200,patched_plan.text)
        self.assertEqual(patched_plan.json()['status'],'paused')

        patched_profile=self.a.post('/api/user/profile',json={'bio':'原生小程序'},headers={'X-HTTP-Method-Override':'PATCH'})
        self.assertEqual(patched_profile.status_code,200,patched_profile.text)
        self.assertEqual(patched_profile.json()['user']['bio'],'原生小程序')

        # Disallowed methods and GET requests must never be overridden.
        self.assertEqual(self.a.get('/api/todos',headers={'X-HTTP-Method-Override':'DELETE'}).status_code,200)
        self.assertEqual(self.a.post(f"/api/todos/{todo['id']}",json={'completed':False},headers={'X-HTTP-Method-Override':'TRACE'}).status_code,405)

    def test_ai_stream_success_and_persists_message(self):
        mock_response = MagicMock()
        mock_response.status_code = 200
        mock_response.iter_lines.return_value = [
            'data: {"choices":[{"delta":{"content":"你好"}}]}'.encode('utf-8'),
            'data: {"choices":[{"delta":{"content":"，今晚可以复习高数。"}}]}'.encode('utf-8'),
            b'data: [DONE]',
        ]
        mock_client = MagicMock()
        mock_client.send.return_value = mock_response
        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client):
                res = self.a.post('/api/ai', json={'messages': [{'role': 'user', 'content': '今晚学什么？'}]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.text, '你好，今晚可以复习高数。')
        cid = res.headers.get('X-Conversation-Id')
        self.assertTrue(cid)
        msgs = self.a.get(f'/api/conversations/{cid}').json()['messages']
        self.assertEqual([m['role'] for m in msgs], ['user', 'assistant'])
        self.assertEqual(msgs[1]['content'], '你好，今晚可以复习高数。')
        mock_response.close.assert_called_once()
        mock_client.close.assert_called_once()

    def test_ai_stream_midstream_disconnect_graceful(self):
        mock_response = MagicMock()
        mock_response.status_code = 200
        def broken_stream():
            yield 'data: {"choices":[{"delta":{"content":"已生成第一段"}}]}'.encode('utf-8')
            raise httpx.ReadTimeout('upstream read timeout')
        mock_response.iter_lines.side_effect = broken_stream
        mock_client = MagicMock()
        mock_client.send.return_value = mock_response
        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client):
                res = self.a.post('/api/ai', json={'messages': [{'role': 'user', 'content': '帮我梳理计划'}]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIn('已生成第一段', res.text)
        self.assertIn('AI 流式连接意外中断，请稍后重试', res.text)
        cid = res.headers.get('X-Conversation-Id')
        msgs = self.a.get(f'/api/conversations/{cid}').json()['messages']
        self.assertEqual(len(msgs), 2)
        self.assertIn('连接中断，以上为已接收内容', msgs[1]['content'])
        mock_response.close.assert_called_once()
        mock_client.close.assert_called_once()

    def test_ai_upstream_error_mapping(self):
        for upstream_status, expected_status in [(401, 503), (429, 429), (500, 502)]:
            mock_response = MagicMock(status_code=upstream_status)
            mock_client = MagicMock()
            mock_client.send.return_value = mock_response
            with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
                with patch.object(main.httpx, 'Client', return_value=mock_client):
                    res = self.a.post('/api/ai', json={'messages': [{'role': 'user', 'content': '测试错误映射'}]})
            self.assertEqual(res.status_code, expected_status)
            mock_response.close.assert_called_once()
            mock_client.close.assert_called_once()

        mock_timeout_client = MagicMock()
        mock_timeout_client.send.side_effect = httpx.ConnectTimeout('connect timeout')
        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_timeout_client):
                res = self.a.post('/api/ai', json={'messages': [{'role': 'user', 'content': '测试超时'}]})
        self.assertEqual(res.status_code, 504)
        mock_timeout_client.close.assert_called_once()

    def test_origin_csrf_and_security_headers(self):
        bad = self.a.post('/api/todos', json={'title': 'evil'}, headers={'Origin': 'https://evil.example.com'})
        self.assertEqual(bad.status_code, 403)
        ok = self.a.get('/api/health')
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.headers.get('Cache-Control'), 'no-store')
        self.assertEqual(ok.headers.get('X-Content-Type-Options'), 'nosniff')

    def test_focus_concurrent_deduplication(self):
        from concurrent.futures import ThreadPoolExecutor
        import threading
        token = self.a.get('/api/auth/get-session').json()['session']['token']
        focus_id = 'focus-' + uuid.uuid4().hex
        barrier = threading.Barrier(8)
        def worker(_):
            cli = TestClient(main.app)
            barrier.wait(timeout=5)
            return cli.post('/api/focus/sessions', headers={'Authorization': 'Bearer ' + token}, json={'sessionId': focus_id, 'durationMinutes': 25}).json()
        with ThreadPoolExecutor(max_workers=8) as pool:
            res = list(pool.map(worker, range(8)))
        dups = [bool(item.get('duplicate')) for item in res]
        self.assertEqual(dups.count(False), 1)
        self.assertEqual(dups.count(True), 7)

    def test_focus_custom_duration_validation(self):
        for mins, sid in [(5, 'focus-min-5'), (120, 'focus-exam-120'), (240, 'focus-max-240')]:
            r = self.a.post('/api/focus/sessions', json={'sessionId': sid, 'durationMinutes': mins})
            self.assertEqual(r.status_code, 200, r.text)
            self.assertTrue(r.json()['ok'])
        stats = self.a.get('/api/views/statistics').json()
        recorded = sorted(rec['totalMinutes'] for rec in stats['focusRecords'])
        self.assertEqual(recorded, [5, 120, 240])

        for bad_val, tag in [(0, 'zero'), (4, 'lt5'), (241, 'gt240'), (True, 'bool'), (25.5, 'float'), ('120', 'str')]:
            r_bad = self.a.post('/api/focus/sessions', json={'sessionId': f'focus-bad-{tag}', 'durationMinutes': bad_val})
            self.assertEqual(r_bad.status_code, 400, f'Expected 400 for {bad_val}, got {r_bad.status_code}')

    def test_task_sync_parses_and_orders_week_day(self):
        doc = (
            "# 六级冲刺计划\n\n## 任务安排\n"
            "- [ ] 第5周 周四（晚上）：写作复盘\n"
            "- [ ] 第1周 周三（晚上）：阅读精练\n"
            "- [ ] 第2周 周一（晚上）：词汇巩固\n"
            "- [ ] 第1周 周二（晚上）：听力精听\n"
        )
        plan = self.a.post('/api/plans', json={'name': '排序测试计划', 'document': doc}).json()['plan']
        res = self.a.get(f"/api/plans/{plan['id']}/tasks").json()['tasks']
        self.assertEqual(
            [(t['weekNumber'], t['dayNumber']) for t in res],
            [(1, 2), (1, 3), (2, 1), (5, 4)],
        )
        self.assertTrue(res[0]['title'].startswith('第1周 周二'))
        self.assertTrue(res[3]['title'].startswith('第5周 周四'))

    def test_ai_agent_native_tool_calling_add_todo_and_isolation(self):
        import base64
        import json as _json

        resp1 = MagicMock(status_code=200)
        resp1.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'content': '',
                    'tool_calls': [{
                        'id': 'call_todo_1',
                        'type': 'function',
                        'function': {
                            'name': 'add_todo',
                            'arguments': '{"title":"今晚复习线性代数第三章"}',
                        },
                    }],
                },
            }],
        }
        resp2 = MagicMock(status_code=200)
        resp2.json.return_value = {
            'choices': [{'message': {'role': 'assistant', 'content': '好的，已经把「今晚复习线性代数第三章」加进你的今日待办里啦！'}}],
        }
        mock_client = MagicMock()
        mock_client.post.side_effect = [resp1, resp2]

        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client):
                res = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '帮我加一条待办：今晚复习线性代数第三章'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIn('今晚复习线性代数第三章', res.text)
        raw_hdr = res.headers.get('X-Agent-Actions')
        self.assertTrue(raw_hdr)
        decoded = _json.loads(base64.b64decode(raw_hdr).decode('utf-8'))
        self.assertEqual(decoded[0]['tool'], 'add_todo')
        self.assertTrue(decoded[0]['ok'])

        todos_a = self.a.get('/api/todos').json()['todos']
        self.assertEqual([t['title'] for t in todos_a], ['今晚复习线性代数第三章'])
        self.assertEqual(self.b.get('/api/todos').json()['todos'], [])
        decisions = self.a.get('/api/agent/decisions').json()['decisions']
        self.assertTrue(any(d['type'] == 'tool:add_todo' and d['status'] == 'executed' for d in decisions))
        mock_client.close.assert_called_once()

    def test_ai_agent_plan_task_course_tools_and_safety_guard(self):
        import base64
        import json as _json

        plan = self.a.post(
            '/api/plans',
            json={
                'name': '六级冲刺计划',
                'document': '# 六级冲刺计划\n\n## 目标\n通过六级\n\n## 任务安排\n- [ ] 第1周 周二：听力精听\n',
            },
        ).json()['plan']

        resp1 = MagicMock(status_code=200)
        resp1.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'content': '',
                    'tool_calls': [
                        {
                            'id': 'c1',
                            'type': 'function',
                            'function': {
                                'name': 'toggle_plan_task',
                                'arguments': _json.dumps({'task_keyword': '听力精听', 'done': True, 'plan_name': '六级'}),
                            },
                        },
                        {
                            'id': 'c2',
                            'type': 'function',
                            'function': {
                                'name': 'add_plan_task',
                                'arguments': _json.dumps({'task_title': '第1周 周六：全真模拟卷一套', 'plan_name': '六级'}),
                            },
                        },
                        {
                            'id': 'c3',
                            'type': 'function',
                            'function': {
                                'name': 'add_course',
                                'arguments': _json.dumps({
                                    'weekday': 3,
                                    'course_name': '算法分析实验',
                                    'period': '第10-12节',
                                    'start_time': '18:00',
                                    'end_time': '20:25',
                                    'classroom': '勤园21-103',
                                }),
                            },
                        },
                    ],
                },
            }],
        }
        resp2 = MagicMock(status_code=200)
        resp2.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '已同步更新你的计划任务与周三课表。'}}]}
        mock_client = MagicMock()
        mock_client.post.side_effect = [resp1, resp2]

        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client):
                res = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '勾选听力精听，加入周六模考，并在周三晚加算法分析实验课'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res.status_code, 200, res.text)
        tasks = self.a.get(f"/api/plans/{plan['id']}/tasks").json()['tasks']
        by_title = {t['title']: t['status'] for t in tasks}
        self.assertEqual(by_title.get('第1周 周二：听力精听'), 'done')
        self.assertEqual(by_title.get('第1周 周六：全真模拟卷一套'), 'pending')
        courses = self.a.get('/api/schedule').json()['courses']
        self.assertTrue(any(c['courseName'] == '算法分析实验' and c['weekday'] == 3 for c in courses))

        # Safety guard: disallowed delete tool must be rejected and logged
        resp_del_1 = MagicMock(status_code=200)
        resp_del_1.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'tool_calls': [{'id': 'cdel', 'type': 'function', 'function': {'name': 'delete_all_courses', 'arguments': '{}'}}],
                },
            }],
        }
        resp_del_2 = MagicMock(status_code=200)
        resp_del_2.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '为防误删，请手动前往课表页删除课程。'}}]}
        mock_client_del = MagicMock()
        mock_client_del.post.side_effect = [resp_del_1, resp_del_2]
        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client_del):
                res_del = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '帮我把课表全删了'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res_del.status_code, 200)
        actions_del = _json.loads(base64.b64decode(res_del.headers.get('X-Agent-Actions')).decode('utf-8'))
        self.assertFalse(actions_del[0]['ok'])
        self.assertEqual(len(self.a.get('/api/schedule').json()['courses']), 1)

    def test_ai_agent_fallback_action_block_when_tools_unsupported(self):
        import base64
        import json as _json

        resp_400 = MagicMock(status_code=400)
        resp_fb = MagicMock(status_code=200)
        resp_fb.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'content': '<AGENT_ACTIONS>[{"tool":"add_todo","args":{"title":"背50个六级核心词"}}]</AGENT_ACTIONS>已帮你把背50个六级核心词记入今日待办。',
                },
            }],
        }
        mock_client = MagicMock()
        mock_client.post.side_effect = [resp_400, resp_fb]

        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client):
                res = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '帮我记个待办：背50个六级核心词'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.text, '已帮你把背50个六级核心词记入今日待办。')
        self.assertNotIn('AGENT_ACTIONS', res.text)
        actions = _json.loads(base64.b64decode(res.headers.get('X-Agent-Actions')).decode('utf-8'))
        self.assertEqual(actions[0]['tool'], 'add_todo')
        self.assertTrue(actions[0]['ok'])
        self.assertEqual([t['title'] for t in self.a.get('/api/todos').json()['todos']], ['背50个六级核心词'])

    def test_ai_agent_create_plan_update_task_and_prepare_focus(self):
        import base64
        import json as _json

        resp1 = MagicMock(status_code=200)
        resp1.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'content': '',
                    'tool_calls': [
                        {
                            'id': 'cp1',
                            'type': 'function',
                            'function': {
                                'name': 'create_plan',
                                'arguments': _json.dumps({
                                    'name': '英语六级真题冲刺',
                                    'goal': '每周完成两套真题并复盘',
                                    'tasks': [
                                        '第1周 周四（19:00-20:00）：完成一套六级听力精听',
                                        '第1周 周六（上午）：限时写作与译文订正',
                                    ],
                                }),
                            },
                        },
                        {
                            'id': 'pf1',
                            'type': 'function',
                            'function': {
                                'name': 'prepare_focus',
                                'arguments': _json.dumps({'minutes': 120, 'topic': '英语六级模考'}),
                            },
                        },
                    ],
                },
            }],
        }
        resp2 = MagicMock(status_code=200)
        resp2.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '已新建计划「英语六级真题冲刺」并准备好 120 分钟专注计时。'}}]}
        mock_client = MagicMock()
        mock_client.post.side_effect = [resp1, resp2]

        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client):
                res = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '给我建一个英语六级真题冲刺计划，并准备2小时专注计时'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res.status_code, 200, res.text)
        actions = _json.loads(base64.b64decode(res.headers.get('X-Agent-Actions')).decode('utf-8'))
        self.assertEqual([a['tool'] for a in actions], ['create_plan', 'prepare_focus'])
        self.assertEqual(actions[0]['target'], 'plan-detail')
        plan_id = actions[0]['planId']
        self.assertTrue(plan_id)
        self.assertEqual(actions[1]['target'], 'focus')
        self.assertEqual(actions[1]['minutes'], 120)

        # prepare_focus must never forge StudyRecord rows
        self.assertEqual(self.a.get('/api/views/statistics').json()['focusRecords'], [])

        # Verify batch add_plan_task (array + dedup), duplicate create_plan rejection, update_plan_task & update_todo
        self.a.post('/api/todos', json={'title': '背单词 30 分钟'})
        resp_batch_1 = MagicMock(status_code=200)
        resp_batch_1.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'tool_calls': [
                        {
                            'id': 'dup_cp',
                            'type': 'function',
                            'function': {'name': 'create_plan', 'arguments': _json.dumps({'name': '英语六级真题冲刺', 'goal': '重复测试'})},
                        },
                        {
                            'id': 'bat1',
                            'type': 'function',
                            'function': {
                                'name': 'add_plan_task',
                                'arguments': _json.dumps({
                                    'plan_name': '英语六级真题冲刺',
                                    'tasks': [
                                        '第1周 周四（19:00-20:00）：完成一套六级听力精听',
                                        '第2周 周一（晚上）：精读真题阅读两篇',
                                    ],
                                }),
                            },
                        },
                        {
                            'id': 'upd1',
                            'type': 'function',
                            'function': {
                                'name': 'update_plan_task',
                                'arguments': _json.dumps({
                                    'plan_name': '英语六级真题冲刺',
                                    'task_keyword': '听力精听',
                                    'new_title': '第1周 周五：限时完成一套六级真题听力',
                                }),
                            },
                        },
                        {
                            'id': 'utd1',
                            'type': 'function',
                            'function': {
                                'name': 'update_todo',
                                'arguments': _json.dumps({'keyword': '背单词', 'new_title': '背六级高频词 50 个'}),
                            },
                        },
                    ],
                },
            }],
        }
        resp_batch_2 = MagicMock(status_code=200)
        resp_batch_2.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '已完成计划任务增改与待办更新。'}}]}
        mock_client_2 = MagicMock()
        mock_client_2.post.side_effect = [resp_batch_1, resp_batch_2]

        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_client_2):
                res2 = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '把听力任务改到周五，再加一条下周阅读任务，并把背单词待办改成50个'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res2.status_code, 200, res2.text)
        actions2 = _json.loads(base64.b64decode(res2.headers.get('X-Agent-Actions')).decode('utf-8'))
        self.assertFalse(actions2[0]['ok'])  # duplicate plan rejected
        self.assertTrue(actions2[1]['ok'])
        self.assertTrue(actions2[2]['ok'])
        self.assertTrue(actions2[3]['ok'])

        plan_tasks = self.a.get(f'/api/plans/{plan_id}/tasks').json()['tasks']
        titles = [t['title'] for t in plan_tasks]
        self.assertEqual(len(titles), 3)
        self.assertIn('第1周 周五：限时完成一套六级真题听力', titles)
        self.assertIn('第2周 周一（晚上）：精读真题阅读两篇', titles)
        plan_doc = self.a.get(f'/api/plans/{plan_id}').json()['document']
        self.assertIn('第1周 周五：限时完成一套六级真题听力', plan_doc)
        todos = self.a.get('/api/todos').json()['todos']
        self.assertEqual([t['title'] for t in todos], ['背六级高频词 50 个'])

    def test_ai_agent_anti_hallucination_retry_and_fallback_warning(self):
        import base64
        import json as _json

        # Case 1: first turn omits tool_calls and hallucinates success -> retry succeeds with create_plan
        r1 = MagicMock(status_code=200)
        r1.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '加好了，已经写进新计划。'}}]}
        r2 = MagicMock(status_code=200)
        r2.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'content': '',
                    'tool_calls': [{
                        'id': 'retry_cp',
                        'type': 'function',
                        'function': {
                            'name': 'create_plan',
                            'arguments': _json.dumps({'name': '英语真题专项', 'goal': '完成真题训练', 'tasks': ['第1周 周五：完成阅读真题一套']}),
                        },
                    }],
                },
            }],
        }
        r3 = MagicMock(status_code=200)
        r3.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '已真正帮你新建计划「英语真题专项」。'}}]}
        mock_retry_ok = MagicMock()
        mock_retry_ok.post.side_effect = [r1, r2, r3]

        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_retry_ok):
                res_ok = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '给我建立一个全新的计划，叫英语真题专项'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res_ok.status_code, 200, res_ok.text)
        self.assertEqual(mock_retry_ok.post.call_count, 3)
        actions_ok = _json.loads(base64.b64decode(res_ok.headers.get('X-Agent-Actions')).decode('utf-8'))
        self.assertEqual(actions_ok[0]['tool'], 'create_plan')
        self.assertTrue(any(p['name'] == '英语真题专项' for p in self.a.get('/api/plans').json()['plans']))

        # Case 2: model refuses tool calls on both turns -> prepend honest warning instead of silent lie
        f1 = MagicMock(status_code=200)
        f1.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '已为你加入计划「不存在的计划」。'}}]}
        f2 = MagicMock(status_code=200)
        f2.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '加好了，写进「六级计划」了。'}}]}
        mock_retry_fail = MagicMock()
        mock_retry_fail.post.side_effect = [f1, f2]

        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_retry_fail):
                res_warn = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '帮我加一条复习任务'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res_warn.status_code, 200, res_warn.text)
        self.assertIn('未触发实际数据写入', res_warn.text)
        self.assertFalse(res_warn.headers.get('X-Agent-Actions'))
        self.assertEqual(mock_retry_fail.post.call_count, 2)

    def test_document_import_docx_pdf_and_edge_cases(self):
        import io as _io
        import docx as _docx
        import PyPDF2 as _PyPDF2

        # 1. Real .docx with heading, paragraph, bullet & table
        doc = _docx.Document()
        doc.add_heading('数据库系统概论复习提纲', level=1)
        doc.add_paragraph('重点掌握关系代数与事务并发控制。')
        tbl = doc.add_table(rows=2, cols=2)
        tbl.cell(0, 0).text = '章节'
        tbl.cell(0, 1).text = '考点'
        tbl.cell(1, 0).text = '第7章'
        tbl.cell(1, 1).text = '两阶段锁协议'
        docx_buf = _io.BytesIO()
        doc.save(docx_buf)

        res_docx = self.a.post(
            '/api/documents',
            files={'file': ('数据库复习提纲.docx', docx_buf.getvalue(), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')},
        )
        self.assertEqual(res_docx.status_code, 201, res_docx.text)
        body_docx = res_docx.json()
        self.assertEqual(body_docx['document']['title'], '数据库复习提纲')
        self.assertEqual(body_docx['meta']['sourceType'], 'docx')
        self.assertIn('# 数据库系统概论复习提纲', body_docx['document']['content'])
        self.assertIn('| 章节 | 考点 |', body_docx['document']['content'])
        self.assertIn('| 第7章 | 两阶段锁协议 |', body_docx['document']['content'])

        # 2. Magic-byte detection when filename lacks extension (WeChat temp upload fallback)
        res_magic = self.a.post(
            '/api/documents',
            files={'file': ('tmpfile_no_ext', docx_buf.getvalue(), 'application/octet-stream')},
            data={'filename': 'wechat_temp'},
        )
        self.assertEqual(res_magic.status_code, 201, res_magic.text)
        self.assertEqual(res_magic.json()['meta']['sourceType'], 'docx')

        # 3. Minimal real PDF with Helvetica text stream + encrypted & blank-page rejections
        pdf_sample = (
            b"%PDF-1.4\n"
            b"1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
            b"2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n"
            b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n"
            b"4 0 obj<</Length 53>>stream\nBT /F1 12 Tf 72 720 Td (Machine Learning Notes Ch3) Tj ET\nendstream\nendobj\n"
            b"5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"
            b"xref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \n0000000237 00000 n \n0000000338 00000 n \n"
            b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n406\n%%EOF"
        )
        res_pdf = self.a.post(
            '/api/documents',
            files={'file': ('ML_Notes.pdf', pdf_sample, 'application/pdf')},
        )
        self.assertEqual(res_pdf.status_code, 201, res_pdf.text)
        self.assertEqual(res_pdf.json()['meta']['sourceType'], 'pdf')
        self.assertIn('Machine Learning Notes Ch3', res_pdf.json()['document']['content'])

        # Blank-page scanned PDF -> 400 clear prompt
        blank_w = _PyPDF2.PdfWriter()
        blank_w.add_blank_page(width=300, height=300)
        blank_buf = _io.BytesIO()
        blank_w.write(blank_buf)
        res_blank = self.a.post('/api/documents', files={'file': ('scan.pdf', blank_buf.getvalue(), 'application/pdf')})
        self.assertEqual(res_blank.status_code, 400)
        self.assertIn('扫描件', res_blank.json()['message'])

        # Encrypted PDF -> 400 clear prompt
        enc_w = _PyPDF2.PdfWriter()
        enc_w.add_blank_page(width=300, height=300)
        enc_w.encrypt('secret123')
        enc_buf = _io.BytesIO()
        enc_w.write(enc_buf)
        res_enc = self.a.post('/api/documents', files={'file': ('locked.pdf', enc_buf.getvalue(), 'application/pdf')})
        self.assertEqual(res_enc.status_code, 400)
        self.assertIn('加密', res_enc.json()['message'])

        # Legacy .doc -> 400 clear prompt; GB18030 .txt -> 201 compatible
        res_doc = self.a.post('/api/documents', files={'file': ('old.doc', b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1', 'application/msword')})
        self.assertEqual(res_doc.status_code, 400)
        self.assertIn('.docx', res_doc.json()['message'])

        res_gbk = self.a.post('/api/documents', files={'file': ('记事本笔记.txt', '中文编码测试内容'.encode('gb18030'), 'text/plain')})
        self.assertEqual(res_gbk.status_code, 201, res_gbk.text)
        self.assertEqual(res_gbk.json()['document']['content'], '中文编码测试内容')

    def test_ai_agent_read_document_and_attached_doc_analysis(self):
        import base64
        import json as _json

        doc_a = self.a.post('/api/documents', json={'title': '深度学习课件第4章', 'content': '# 第4章 反向传播\n链式法则与梯度裁剪要点。'}).json()['document']
        doc_b = self.b.post('/api/documents', json={'title': '用户B私密笔记', 'content': 'SECRET_B_DOC'}).json()['document']

        # 1. Cross-user documentId in studioContext must fail closed (404)
        res_iso = self.a.post(
            '/api/ai',
            json={
                'messages': [{'role': 'user', 'content': '帮我分析这份文档'}],
                'studioContext': {'kind': 'companion', 'enableAgent': True, 'documentId': doc_b['id']},
            },
        )
        self.assertEqual(res_iso.status_code, 404)

        # 2. Attached documentId injects doc text into system prompt
        captured = {}
        resp_att = MagicMock(status_code=200)
        resp_att.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '《深度学习课件第4章》核心是链式法则与梯度裁剪。'}}]}
        def capture_post(url, headers=None, json=None):
            captured['payload'] = json
            return resp_att
        mock_cli_att = MagicMock()
        mock_cli_att.post.side_effect = capture_post
        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_cli_att):
                res_att = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '总结这份文档重点'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True, 'documentId': doc_a['id']},
                    },
                )
        self.assertEqual(res_att.status_code, 200, res_att.text)
        sys_prompt = captured['payload']['messages'][0]['content']
        self.assertIn('深度学习课件第4章', sys_prompt)
        self.assertIn('链式法则与梯度裁剪要点', sys_prompt)

        # 3. read_document tool execution & isolation
        r_tool_1 = MagicMock(status_code=200)
        r_tool_1.json.return_value = {
            'choices': [{
                'message': {
                    'role': 'assistant',
                    'content': '',
                    'tool_calls': [{'id': 'rd1', 'type': 'function', 'function': {'name': 'read_document', 'arguments': _json.dumps({'keyword': '深度学习'})}}],
                },
            }],
        }
        r_tool_2 = MagicMock(status_code=200)
        r_tool_2.json.return_value = {'choices': [{'message': {'role': 'assistant', 'content': '已读取《深度学习课件第4章》并梳理核心重点。'}}]}
        seen_tool_msgs = []
        def capture_seq(url, headers=None, json=None):
            seen_tool_msgs.append(json)
            return r_tool_1 if len(seen_tool_msgs) == 1 else r_tool_2
        mock_cli_tool = MagicMock()
        mock_cli_tool.post.side_effect = capture_seq
        with patch.dict(os.environ, {'AI_BASE_URL': 'https://ai.example/v1', 'AI_MODEL': 'agnes-test', 'AI_API_KEY': 'test-key'}):
            with patch.object(main.httpx, 'Client', return_value=mock_cli_tool):
                res_tool = self.a.post(
                    '/api/ai',
                    json={
                        'messages': [{'role': 'user', 'content': '读一下我上传的深度学习课件，给我总结重点'}],
                        'studioContext': {'kind': 'companion', 'enableAgent': True},
                    },
                )
        self.assertEqual(res_tool.status_code, 200, res_tool.text)
        actions = _json.loads(base64.b64decode(res_tool.headers.get('X-Agent-Actions')).decode('utf-8'))
        self.assertEqual(actions[0]['tool'], 'read_document')
        self.assertTrue(actions[0]['ok'])
        tool_reply_msg = [m for m in seen_tool_msgs[1]['messages'] if m.get('role') == 'tool'][0]['content']
        self.assertIn('反向传播', tool_reply_msg)
        self.assertNotIn('SECRET_B_DOC', tool_reply_msg)

    def test_schedule_edit_and_agent_decisions_filter(self):
        # 1. Create course and edit it via PATCH + POST override
        created = self.a.post(
            '/api/schedule',
            json={
                'weekday': 2,
                'courseName': '移动项目开发',
                'period': '第3-4节',
                'startTime': '09:45',
                'endTime': '11:25',
                'classroom': '勤园21-103',
                'teacher': '马老师',
            },
        )
        self.assertEqual(created.status_code, 201, created.text)
        cid = created.json()['course']['id']

        edited = self.a.patch(
            f'/api/schedule/{cid}',
            json={
                'weekday': 4,
                'courseName': '移动项目开发实训',
                'period': '第6-7节',
                'startTime': '13:20',
                'endTime': '14:55',
                'classroom': '恕园12-404',
                'teacher': '马国春',
            },
        )
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()['course']['weekday'], 4)
        self.assertEqual(edited.json()['course']['classroom'], '恕园12-404')

        # MiniProgram method-override PATCH support
        edited_mp = self.a.post(
            f'/api/schedule/{cid}',
            json={
                'weekday': 4,
                'courseName': '移动项目开发',
                'period': '第6-7节',
                'startTime': '13:20',
                'endTime': '14:55',
                'classroom': '勤园21-103',
                'teacher': '马国春',
            },
            headers={'X-HTTP-Method-Override': 'PATCH'},
        )
        self.assertEqual(edited_mp.status_code, 200, edited_mp.text)
        self.assertEqual(edited_mp.json()['course']['courseName'], '移动项目开发')

        # Invalid time range -> 400; cross-user edit -> 404
        bad_time = self.a.patch(
            f'/api/schedule/{cid}',
            json={
                'weekday': 4,
                'courseName': '移动项目开发',
                'period': '第6-7节',
                'startTime': '15:00',
                'endTime': '14:00',
            },
        )
        self.assertEqual(bad_time.status_code, 400)
        self.assertEqual(
            self.b.patch(
                f'/api/schedule/{cid}',
                json={
                    'weekday': 1,
                    'courseName': '越权修改',
                    'period': '第1-2节',
                    'startTime': '08:05',
                    'endTime': '09:35',
                },
            ).status_code,
            404,
        )

        # 2. AgentDecision filtering and executed/rejected stats
        uid_a = self.a.get('/api/auth/get-session').json()['user']['id']
        with Session() as session:
            main.create(session, 'AgentDecision', {
                'userId': uid_a,
                'type': 'tool:add_todo',
                'reason': '已添加待办：测试审计日志',
                'action': {'tool': 'add_todo', 'ok': True},
                'status': 'executed',
            })
            main.create(session, 'AgentDecision', {
                'userId': uid_a,
                'type': 'tool:delete_all',
                'reason': '已拦截未授权操作：删除类动作请手动确认',
                'action': {'tool': 'delete_all', 'ok': False},
                'status': 'rejected',
            })
            session.commit()

        all_res = self.a.get('/api/agent/decisions').json()
        self.assertEqual(all_res['stats']['total'], 2)
        self.assertEqual(all_res['stats']['executed'], 1)
        self.assertEqual(all_res['stats']['rejected'], 1)
        rej_only = self.a.get('/api/agent/decisions', params={'status': 'rejected'}).json()
        self.assertEqual(len(rej_only['decisions']), 1)
        self.assertEqual(rej_only['decisions'][0]['type'], 'tool:delete_all')
        todo_only = self.a.get('/api/agent/decisions', params={'type': 'tool:add_todo'}).json()
        self.assertEqual(len(todo_only['decisions']), 1)

    def test_ai_prompt_messages_live_time_anchor(self):
        from datetime import datetime
        stale_history = [
            {'role': 'user', 'content': '今天先做什么'},
            {'role': 'assistant', 'content': '现在是 10:16，离 10:40 的《移动项目开发》还有 24 分钟'},
            {'role': 'user', 'content': '你说现在几点？'},
        ]
        fixed_moment = datetime(2026, 12, 10, 19, 47)
        sys_prompt = main.ai_system_prompt('companion', '当前时间（北京时间）：2026-12-10 19:47，周四，晚上。', enable_agent=False)
        self.assertIn('时间基准硬约束', sys_prompt)
        built = main.build_ai_prompt_messages(sys_prompt, stale_history, moment=fixed_moment)
        self.assertEqual(built[0]['role'], 'system')
        self.assertIn('2026-12-10 19:47', built[-1]['content'])
        self.assertIn('周四', built[-1]['content'])
        self.assertIn('晚上', built[-1]['content'])
        self.assertTrue(built[-1]['content'].endswith('你说现在几点？'))
        # Must not mutate caller history objects (prevents leaking tag into DB)
        self.assertEqual(stale_history[-1]['content'], '你说现在几点？')


class CacheTests(unittest.TestCase):
    def test_redis_isolation_invalidation_and_shared_limit(self):
        if not os.getenv('REDIS_URL'):self.skipTest('Run in backend container for real Redis checks')
        c=UserCache();other=UserCache();uid=uuid.uuid4().hex;calls=[]
        def load():calls.append(1);return {'value':len(calls)}
        self.assertEqual(c.read(uid,'x',load),{'value':1})
        self.assertEqual(other.read(uid,'x',load),{'value':1})
        self.assertEqual(c.read(uid+'other','x',load),{'value':2})
        c.invalidate(uid)
        self.assertEqual(other.read(uid,'x',load),{'value':3})
        scope=uuid.uuid4().hex
        self.assertTrue(c.rate_allowed(scope,2));self.assertTrue(other.rate_allowed(scope,2));self.assertFalse(c.rate_allowed(scope,2))

    def test_redis_down_falls_back(self):
        c=UserCache('redis://127.0.0.1:1/0')
        self.assertEqual(c.read('u','x',lambda:{'database':'ok'}),{'database':'ok'})

    def test_timetable_text(self):
        rows=parse_text('星期一\n第1-2节\n高等数学\n教师：张老师\n场地：201')
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['courseName'],'高等数学')
        self.assertEqual(rows[0]['startTime'],'08:05')
        self.assertEqual(rows[0]['classroom'],'201')
        self.assertEqual(rows[0]['teacher'],'张老师')
        self.assertEqual(parse_text('星期一\n第1-2节\n第1-2节'),[])

    def test_timetable_text_hznu_multiline_and_wrapped_teacher(self):
        sample=(
            '星期一\n'
            '第4-5节\n'
            '北洋军阀史\n'
            '(4-5节)1-3周,5-16周/校区:仓前/场地:恕园12号楼404/教师:陈明华/教学班组成:历史241\n'
            '第4-5节\n'
            '北洋军阀史\n'
            '(4-5节)第4周/校区:仓前/场地:恕园12号楼404/教师:徐\n'
            '杨/教学班组成:历史241\n'
            '星期二\n'
            '移动项目开发\n'
            '第3节\n'
            '(3-3节)1-16周/校区:仓前/场地:勤园21号楼103/教师:马国春/教学班组成:数科242\n'
            '08:05-09:35 大学物理 教师：王老师 场地：勤园1号楼101\n'
            '第6-7节\n'
            '考研英语\n'
            '(6-7节)1-16周/校区:仓前/场地:勤园6号楼207/教师:胡新华/教学班组成:护理241\n'
            '防医学242预防医学243预\n'
            '防医学244\n'
            '星期四\n'
            '第6-7节\n'
            '操作系统\n'
            '(6-7节)1-16周/校区:仓前/场地:勤园7号楼209/教师:李旭静/教学班组成:数科241\n'
            ')241;经亨颐(数学\n'
            '242经亨颐数学\n'
        )
        rows=parse_text(sample)
        self.assertEqual(len(rows),6)
        self.assertEqual([(r['weekday'],r['courseName'],r['period'],r['classroom'],r['teacher']) for r in rows],[
            (1,'北洋军阀史','第4-5节','恕园12号楼404','陈明华'),
            (1,'北洋军阀史','第4-5节','恕园12号楼404','徐杨'),
            (2,'移动项目开发','第3节','勤园21号楼103','马国春'),
            (2,'大学物理','第1-2节','勤园1号楼101','王老师'),
            (2,'考研英语','第6-7节','勤园6号楼207','胡新华'),
            (4,'操作系统','第6-7节','勤园7号楼209','李旭静'),
        ])

    def test_ocr_hznu_full_15_course_table_and_missing_period_row(self):
        B=ocr_schedule.Box
        boxes=[
            B('洪东周课表',560,290,780,340),
            B('节次',8,350,62,386),
            B('星期一',115,350,195,386),
            B('星期二',310,350,390,386),
            B('星期三',505,350,585,386),
            B('星期四',700,350,780,386),
            B('星期五',895,350,975,386),
            # Period column (intentionally omit '11' and keep tight spacing to verify missing/dense period handling)
            B('1',12,410,32,438),B('2',12,462,32,490),B('3',12,516,32,544),
            B('4',12,588,32,616),B('5',12,720,32,748),B('6',12,812,32,840),
            B('7',12,920,32,948),B('8',12,1022,32,1050),B('9',12,1076,32,1104),
            B('10',8,1132,36,1154),B('12',8,1170,36,1192),
            # Mon 4-5 stacked sessions + wrapped 徐 / 杨
            B('北洋军阀史',68,576,170,602),
            B('(4-5节)1-3周,5-16周/校区:仓',68,604,242,624),
            B('前/场地:恕园12号楼404/教',68,626,242,646),
            B('师:陈明华/教学班组成:历史',68,648,242,668),
            B('241',68,670,112,690),
            B('北洋军阀史',68,704,170,730),
            B('(4-5节)第4周/校区:仓前/场',68,732,242,752),
            B('地:恕园12号楼404/教师:徐',68,754,242,774),
            B('杨/教学班组成:历史241',68,776,228,796),
            # Tue 3, 4-5, 6-7 (long roster), 10-12
            B('移动项目开发',264,500,384,526),
            B('(3-3节)1-16周/校区:仓前/场',264,528,438,548),
            B('地:勤园21号楼103/教师:马',264,550,438,570),
            B('国春/教学班组成:数科242',264,572,430,592),
            B('移动项目开发',264,606,384,632),
            B('(4-5节)1-16周/校区:仓前/场',264,634,438,654),
            B('地:勤园21号楼103/教师:马',264,656,438,676),
            B('国春/教学班组成:数科242',264,678,430,698),
            B('考研英语',264,804,352,830),
            B('(6-7节)1-16周/校区:仓前/场',264,832,438,852),
            B('地:勤园6号楼207/教师:胡新',264,854,438,874),
            B('华/教学班组成:护理241;护',264,876,438,896),
            B('理242;护理243;护理244;护理',264,898,438,918),
            B('245;护理246;预防医学241;预',264,920,438,940),
            B('防医学242;预防医学243;预',264,942,438,962),
            B('防医学244',264,964,348,984),
            B('算法设计初步',264,1124,384,1148),
            B('(10-12节)4周,8周,12周,16周',264,1150,438,1170),
            B('/校区:仓前/场地:勤园21号楼',264,1172,438,1192),
            B('202/教师:张仁军/教学班组',264,1194,438,1214),
            B('成:数科242',264,1216,356,1236),
            # Wed 1-3, 4-5, 6-7, 8-9
            B('算法设计初步',460,396,580,422),
            B('(1-3节)1-3周,5-7周,9-11周',460,424,634,444),
            B(',13-15周/校区:仓前/场地:勤',460,446,634,466),
            B('园7号楼303/教师:张仁军/教',460,468,634,488),
            B('学班组成:数科242',460,490,590,510),
            B('机器学习',460,606,546,632),
            B('(4-5节)1-16周/校区:仓前/场',460,634,634,654),
            B('地:勤园7号楼206/教师:裘会',460,656,634,676),
            B('平/教学班组成:数科241;数',460,678,634,698),
            B('科242',460,700,506,720),
            B('多元统计分析',460,804,580,830),
            B('(6-7节)1-16周/校区:仓前/场',460,832,634,852),
            B('地:勤园21号楼202/教师:张',460,854,634,874),
            B('慧增/教学班组成:数科241;',460,876,634,896),
            B('数科242',460,898,522,918),
            B('多元统计分析',460,1016,580,1042),
            B('(8-9节)1-16周/校区:仓前/场',460,1044,634,1064),
            B('地:勤园21号楼202/教师:张',460,1066,634,1086),
            B('慧增/教学班组成:数科241;',460,1088,634,1108),
            B('数科242',460,1110,522,1130),
            # Thu 6-7 long wrapped roster
            B('操作系统',656,804,742,830),
            B('(6-7节)1-16周/校区:仓前/场',656,832,830,852),
            B('地:勤园7号楼209/教师:李旭',656,854,830,874),
            B('静/教学班组成:数科241;数',656,876,830,896),
            B('科242;经亨颐(数学',656,898,810,918),
            B(')241;经亨颐(数学',656,920,810,940),
            B(')242;经亨颐(数学',656,942,810,962),
            B(')243;经亨颐(数学',656,964,810,984),
            B(')244;经亨颐(数学',656,986,810,1006),
            B(')245;经亨颐(数学)246',656,1008,826,1028),
            # Fri 1-2, 3-4, 6-7, 8-9
            B('数据可视化',852,396,954,422),
            B('(1-2节)1-16周/校区:仓前/场',852,424,1026,444),
            B('地:勤园7号楼303/教师:姚乐',852,446,1026,466),
            B('/教学班组成:数科241;数科',852,468,1026,488),
            B('242',852,490,886,510),
            B('操作系统',852,500,938,526),
            B('(3-4节)1-16周/校区:仓前/场',852,528,1026,548),
            B('地:勤园21号楼208/教师:李',852,550,1026,570),
            B('旭静/教学班组成:数科241;',852,572,1026,592),
            B('数科242;经亨颐(数学',852,594,1006,614),
            B(')241;经亨颐(数学',852,616,1006,636),
            B(')242;经亨颐(数学',852,638,1006,658),
            B(')243;经亨颐(数学',852,660,1006,680),
            B(')244;经亨颐(数学',852,682,1006,702),
            B(')245;经亨颐(数学)246',852,704,1022,724),
            B('数据可视化',852,804,954,830),
            B('(6-7节)1-16周/校区:仓前/场',852,832,1026,852),
            B('地:勤园21号楼208/教师:姚',852,854,1026,874),
            B('乐/教学班组成:数科241;数',852,876,1026,896),
            B('科242',852,898,898,918),
            B('机器学习',852,1016,938,1042),
            B('(8-9节)1-16周/校区:仓前/场',852,1044,1026,1064),
            B('地:勤园21号楼103/教师:姚',852,1066,1026,1086),
            B('乐/教学班组成:数科241;数',852,1088,1026,1108),
            B('科242',852,1110,898,1130),
        ]
        with patch.object(ocr_schedule,'load_boxes',return_value=(boxes,1060,2100)):
            rebuilt=ocr_schedule.ocr_schedule('dummy.jpg')
        courses=parse_text(rebuilt)
        expected=[
            (1,'北洋军阀史','第4-5节','10:40','12:10','恕园12号楼404','陈明华'),
            (1,'北洋军阀史','第4-5节','10:40','12:10','恕园12号楼404','徐杨'),
            (2,'移动项目开发','第3节','09:45','10:30','勤园21号楼103','马国春'),
            (2,'移动项目开发','第4-5节','10:40','12:10','勤园21号楼103','马国春'),
            (2,'考研英语','第6-7节','13:20','14:55','勤园6号楼207','胡新华'),
            (2,'算法设计初步','第10-12节','18:00','20:25','勤园21号楼202','张仁军'),
            (3,'算法设计初步','第1-3节','08:05','10:30','勤园7号楼303','张仁军'),
            (3,'机器学习','第4-5节','10:40','12:10','勤园7号楼206','裘会平'),
            (3,'多元统计分析','第6-7节','13:20','14:55','勤园21号楼202','张慧增'),
            (3,'多元统计分析','第8-9节','15:05','16:40','勤园21号楼202','张慧增'),
            (4,'操作系统','第6-7节','13:20','14:55','勤园7号楼209','李旭静'),
            (5,'数据可视化','第1-2节','08:05','09:35','勤园7号楼303','姚乐'),
            (5,'操作系统','第3-4节','09:45','11:25','勤园21号楼208','李旭静'),
            (5,'数据可视化','第6-7节','13:20','14:55','勤园21号楼208','姚乐'),
            (5,'机器学习','第8-9节','15:05','16:40','勤园21号楼103','姚乐'),
        ]
        self.assertEqual(len(courses),15,rebuilt)
        actual=[(c['weekday'],c['courseName'],c['period'],c['startTime'],c['endTime'],c['classroom'],c['teacher']) for c in courses]
        self.assertEqual(actual,expected)

    def test_parser_helper_functions_modular(self):
        self.assertEqual(strip_decorations('★【高等数学】（上）'), '高等数学上')
        self.assertEqual(strip_detail_suffix('机器学习 校区:仓前/教师:裘会平'), '机器学习')
        self.assertEqual(strip_period_and_weeks('第1-2节 1-16周 操作系统').strip(), '操作系统')
        self.assertEqual(strip_class_prefixes('数科242;经亨颐241 算法设计初步'), '算法设计初步')
        self.assertEqual(clean_name('★数科242 移动项目开发 第3节 1-16周 教师:马国春'), '移动项目开发')
        self.assertEqual(clean_name('校区:仓前'), '')

    def test_database_now_no_deprecation_warning(self):
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter('always')
            ts = main.now()
        dep_warnings = [w for w in caught if issubclass(w.category, DeprecationWarning)]
        self.assertEqual(dep_warnings, [])
        self.assertIsNone(ts.tzinfo)

if __name__=='__main__':
    try:unittest.main(verbosity=2)
    finally:engine.dispose();temp.cleanup()
