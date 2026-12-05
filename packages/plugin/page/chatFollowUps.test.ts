import { expect, test } from 'bun:test';
import { replyFollowUps } from './chatFollowUps';

test('recommends distinct questions about the issues in an inspection reply', () => {
  const questions = replyFollowUps({ card: {
    cardType: 'advice', title: '体检建议', scoreSummary: '有 2 项可关注',
    items: [
      { id: 'a', category: 'save_quota', problem: '备用号的5小时窗口即将重置', suggestion: '', benefit: '' },
      { id: 'b', category: 'save_quota', problem: 'Antigravity CLI副槽与主槽共用模型', suggestion: '', benefit: '' },
    ],
  } });
  expect(questions).toEqual([
    '「备用号的5小时窗口」重置前还剩多少额度？',
    '「Antigravity CLI」的副槽适合用什么模型？',
  ]);
});

test('uses the account and visible bill to propose quota follow-ups', () => {
  const questions = replyFollowUps({ card: { cardType: 'insight', topic: 'quota', title: '额度', sections: [
    { heading: '备用号 B', rows: [{ label: '状态', value: 'Command Code Plan' }] },
    { heading: '整机账单', rows: [{ label: '今日', value: '$0.2' }] },
  ] } });
  expect(questions).toEqual([
    '「备用号 B」的额度几点重置？',
    '「备用号 B」额度不足时，哪个账号可以接替？',
    '今天和近 7 天的日均花费差多少？',
  ]);
});

test('grounds free-text follow-ups in the reply and skips acknowledgements', () => {
  const questions = replyFollowUps({ text: '备用号 B 的5小时窗口还剩 65%。本轮缓存命中率达到 80%。' });
  expect(questions).toHaveLength(3);
  expect(questions[0]).toContain('备用号 B');
  expect(questions[1]).toContain('缓存命中率');
  expect(questions[2]).toContain('能用到重置吗');
  expect(replyFollowUps({ text: '备用号 B 的5小时窗口还剩 65%。' })).toHaveLength(2);
  expect(replyFollowUps({ text: '好的。' })).toEqual([]);
});
