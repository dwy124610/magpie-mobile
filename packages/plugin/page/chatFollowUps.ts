import type { BotMessage } from '../../protocol/src/bot';

type Reply = Pick<BotMessage, 'card' | 'effect' | 'context' | 'text'>;

function subject(value?: string) {
  const clean = value?.replace(/^[\s#>*•-]+|[\s*_\x60]+$/g, '').trim();
  if (!clean || /@|https?:\/\/|密码|口令|密钥|api.?key|bearer/i.test(clean)) return;
  const chars = Array.from(clean);
  return '「' + chars.slice(0, 32).join('') + (chars.length > 32 ? '…' : '') + '」';
}

function adviceQuestion(problem: string, name: string) {
  const target = (suffix: RegExp) => subject(problem.replace(suffix, '')) ?? name;
  if (/可接替当前账号$/.test(problem)) return target(/可接替当前账号$/) + '可以承接哪些模型的请求？';
  if (/正在冷却$/.test(problem)) return target(/正在冷却$/) + '预计什么时候结束冷却？';
  if (/登录已过期$/.test(problem)) return target(/登录已过期$/) + '登录过期会影响哪些请求？';
  if (/副槽与主槽共用模型$/.test(problem)) return target(/副槽与主槽共用模型$/) + '的副槽适合用什么模型？';
  if (/(快|即将)重置$/.test(problem)) return target(/(快|即将)重置$/) + '重置前还剩多少额度？';
  if (/重置/.test(problem)) return name + '，重置前还能用多少额度？';
  if (/登录|过期/.test(problem)) return name + '，会影响哪些请求？';
  if (/冷却/.test(problem)) return name + '，预计什么时候恢复？';
  if (/副槽/.test(problem)) return name + '，哪些模型适合做副槽？';
  if (/测速|延迟/.test(problem)) return name + '，是偶发慢还是持续偏慢？';
  if (/接替|备用/.test(problem)) return name + '，可以承接哪些模型的请求？';
  return name + '，怎么确认这个问题还存在？';
}

function fromCard({ card, effect, context }: Reply): string[] {
  if (effect?.status === 'applied' || effect?.status === 'confirmed') {
    const name = subject(effect.title);
    return name ? [name + '，实际生效了哪些改动？', name + '，如何核对当前配置？'] : [];
  }
  if (!card) return [];
  switch (card.cardType) {
    case 'advice': {
      const problems = [...new Set(card.items.map(item => item.problem))].flatMap(problem => {
        const name = subject(problem);
        return name ? [{ problem, name }] : [];
      });
      if (!problems.length) return ['这次体检覆盖了哪些账号和规则？', '哪些检查项缺少数据？'];
      const questions = problems.map(({ problem, name }) => adviceQuestion(problem, name));
      return problems.length === 1 ? [...questions, problems[0]!.name + '，我可以先核对哪些数据？'] : questions;
    }
    case 'insight': {
      const rowLabel = (heading: string) => subject(card.sections.find(section => section.heading === heading)
        ?.rows.find(row => row.label !== '当前状态')?.label);
      switch (card.topic) {
        case 'quota': {
          const accounts = card.sections.filter(section => section.rows.some(row => row.label === '状态'));
          const name = subject(context?.displayLabel) ?? subject(accounts[0]?.heading);
          const window = subject(context?.window);
          const questions = name
            ? [name + (window ? '的' + window + '窗口' : '的额度') + '几点重置？', name + '额度不足时，哪个账号可以接替？']
            : ['哪些账号还没有可用的额度数据？', '已知窗口中哪些最先重置？'];
          if (card.sections.some(section => section.heading === '整机账单')) questions.push('今天和近 7 天的日均花费差多少？');
          return questions;
        }
        case 'config': {
          const pool = rowLabel('供应商号池');
          const agent = rowLabel('Agent 模型');
          const route = rowLabel('路由组');
          return [
            pool ? pool + '的号池按什么规则分配请求？' : '有哪些供应商配置了号池？',
            agent ? agent + '的主槽和副槽各用哪个模型？' : '哪些账号开启了 429 冷却？',
            ...(route ? [route + '的路由规则会匹配哪些请求？'] : []),
          ];
        }
        case 'usage': return ['哪几个模型贡献了最多花费？', '缓存命中率对这段时间的费用有什么影响？', '哪段时间的用量变化最大？'];
        case 'trace_diagnosis': return ['最近哪些请求触发了回退？', '失败请求主要集中在哪个供应商？', '耗时主要在首字节前还是响应生成阶段？'];
      }
    }
    case 'speed_rank': {
      const fastest = card.items.find(item => item.ok && item.fastest) ?? card.items.find(item => item.ok);
      const success = subject(fastest?.displayLabel);
      const failure = subject(card.items.find(item => !item.ok)?.displayLabel);
      return [
        success ? success + '近期的延迟稳定吗？' : '已有测速记录覆盖了哪些账号？',
        failure ? failure + '这次测速失败的原因是什么？' : '同一模型下，哪些账号可以作为低延迟备选？',
      ];
    }
    case 'alert': {
      const name = subject(card.title);
      return name ? [adviceQuestion(card.title, name), name + '，如何核对目前的状态？'] : [];
    }
    case 'mutation': {
      if (card.status !== 'applied' && card.status !== 'confirmed' && card.status !== 'failed') return [];
      const name = subject(card.title);
      return name ? [name + '，操作前后有哪些差异？', name + '，如何确认当前状态？'] : [];
    }
  }
}

export function replyFollowUps(reply: Reply): string[] {
  const cardQuestions = fromCard(reply);
  if (cardQuestions.length) return [...new Set(cardQuestions)].slice(0, 3);
  if (reply.card) return [];

  const parts = (reply.text ?? '').replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, '').split(/[。！？\r\n]+/);
  const lines = parts.filter(line => line.trim().length >= 6);
  const topics = lines.flatMap<[string, string]>(line => {
    const name = subject(line);
    if (!name) return [];
    if (/冷却|限流|429/.test(line)) return [[name + '，还有哪些账号可以接替？', name + '，这次冷却是由什么错误触发的？']];
    if (/额度|重置|窗口/.test(line)) return [[name + '，对应的额度窗口几点重置？', name + '，按当前消耗速度能用到重置吗？']];
    if (/延迟|测速|耗时/.test(line)) return [[name + '，怎么比较同一模型的延迟？', name + '，最近几次测速的结果稳定吗？']];
    if (/路由|配置|副槽/.test(line)) return [[name + '，这对实际请求的分配有什么影响？', name + '，怎样核对这个配置是否生效？']];
    if (/花费|用量|缓存命中/.test(line)) return [[name + '，主要由哪些调用贡献？', name + '，跟上一统计周期比有何变化？']];
    return [];
  });
  if (topics.length) return [...new Set([...topics.map(([first]) => first), ...topics.map(([, second]) => second)])].slice(0, 3);
  const name = subject(reply.context?.displayLabel) ?? lines.map(subject).find(Boolean);
  if (!name) return [];
  return [
    name + '，这个判断有哪些数据支持？',
    name + '，哪些情况会改变这个结论？',
  ];
}
