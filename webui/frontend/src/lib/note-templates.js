import { isoDate, isoMonth } from './date-format.js';

function padDatePart(value) {
  return String(value).padStart(2, '0');
}

function shortDate(date = new Date()) {
  return [
    padDatePart(date.getDate()),
    padDatePart(date.getMonth() + 1),
    String(date.getFullYear()).slice(-2),
  ].join('-');
}

function timeLabel(date = new Date()) {
  return `${padDatePart(date.getHours())}:${padDatePart(date.getMinutes())}`;
}

// A title with a date: «День 2026-10-14». The date is ISO in both languages, because a title
// becomes a file name and a list of files sorts by text: day first put the 1st of every month
// before the 2nd, whatever year it was.
function titleWithDate(prefix, ctx) {
  return `${prefix} ${ctx.localDate}`;
}

// `locale` no longer shapes the date (see titleWithDate); it stays in the signature because the
// templates and their callers pass it, and a date is not the only thing a template may want it for.
function context(title, date = new Date()) {
  return {
    title: title || 'Untitled',
    date,
    localDate: isoDate(date),
    monthLabel: isoMonth(date),
    shortDate: shortDate(date),
    time: timeLabel(date),
  };
}

export const noteTemplates = [
  {
    id: 'daily-note',
    group: 'Journal',
    title: 'Daily Note',
    description: 'Daily focus, quick log, tasks, gratitude, and links created today.',
    category: 'Daily',
    tags: ['daily', 'journal'],
    suggestedTitle: (ctx) => titleWithDate('Daily', ctx),
    content: ({ localDate, time }) => `# Daily Note

Date: ${localDate}
Started: ${time}

## Focus
-

## Tasks
- [ ]

## Quick Log
-

## Notes Created Today
-

## Gratitude
-

## Shutdown
- What moved forward:
- What needs attention tomorrow:
`,
  },
  {
    id: 'weekly-review',
    group: 'Journal',
    title: 'Weekly Review',
    description: 'Review outcomes, open loops, wins, lessons, and next week priorities.',
    category: 'Reviews',
    tags: ['weekly', 'review'],
    suggestedTitle: (ctx) => titleWithDate('Weekly Review', ctx),
    content: ({ localDate }) => `# Weekly Review

Week of ${localDate}

## Wins
-

## Shipped / Finished
-

## Open Loops
- [ ]

## Lessons
-

## People To Follow Up With
-

## Next Week Priorities
1.
2.
3.
`,
  },
  {
    id: 'meeting-note',
    group: 'Work',
    title: 'Meeting Notes',
    description: 'Agenda, participants, decisions, notes, and action items with owners.',
    category: 'Meetings',
    tags: ['meeting'],
    suggestedTitle: (ctx) => titleWithDate('Meeting', ctx),
    content: ({ title, localDate, time }) => `# ${title}

Date: ${localDate}
Time: ${time}
Project:
Participants:

## Agenda
-

## Notes
-

## Decisions
-

## Action Items
- [ ] Task - Owner - Due

## Follow-up
-
`,
  },
  {
    id: 'one-on-one',
    group: 'Work',
    title: '1:1 Meeting',
    description: 'A lightweight one-on-one template for context, agenda, feedback, and follow-ups.',
    category: 'People',
    tags: ['meeting', '1on1'],
    suggestedTitle: (ctx) => titleWithDate('1-1', ctx),
    content: ({ localDate }) => `# 1:1

Date: ${localDate}
Person:
Context:

## Their Updates
-

## My Updates
-

## Questions
-

## Feedback
-

## Commitments
- [ ]
`,
  },
  {
    id: 'project-brief',
    group: 'Work',
    title: 'Project Brief',
    description: 'Outcome, scope, stakeholders, milestones, risks, and success criteria.',
    category: 'Projects',
    tags: ['project'],
    suggestedTitle: () => 'Project Brief',
    content: ({ title, localDate }) => `# ${title}

Created: ${localDate}
Status: Draft
Owner:

## Outcome
What should be true when this project is done?

## Why Now
-

## Scope
### In
-

### Out
-

## Stakeholders
-

## Milestones
- [ ]

## Risks
-

## Success Criteria
-

## Related Notes
-
`,
  },
  {
    id: 'work-session',
    group: 'Work',
    title: 'Work Session',
    description: 'Focused work block with intention, constraints, log, outputs, and next step.',
    category: 'Work Sessions',
    tags: ['work-session'],
    suggestedTitle: (ctx) => titleWithDate('Work Session', ctx),
    content: ({ localDate, time }) => `# Work Session

Date: ${localDate}
Started: ${time}
Project:

## Intention
-

## Constraints
-

## Session Log
-

## Output
-

## Next Step
- [ ]
`,
  },
  {
    id: 'decision-record',
    group: 'Work',
    title: 'Decision Record',
    description: 'Capture context, options, decision, trade-offs, and revisit date.',
    category: 'Decisions',
    tags: ['decision', 'adr'],
    suggestedTitle: () => 'Decision -',
    content: ({ title, localDate }) => `# ${title}

Date: ${localDate}
Status: Proposed
Owner:

## Context
-

## Options Considered
1.
2.
3.

## Decision
-

## Consequences
### Positive
-

### Negative / Trade-offs
-

## Revisit
Date:
Signal:
`,
  },
  {
    id: 'research-note',
    group: 'Knowledge',
    title: 'Research Note',
    description: 'Research question, sources, evidence, synthesis, and confidence.',
    category: 'Research',
    tags: ['research'],
    suggestedTitle: () => 'Research -',
    content: ({ title, localDate }) => `# ${title}

Date: ${localDate}
Question:
Confidence: Low / Medium / High

## Why This Matters
-

## Sources
-

## Evidence
-

## Synthesis
-

## Open Questions
-

## Next Reading
-
`,
  },
  {
    id: 'topic-moc',
    group: 'Knowledge',
    title: 'Topic map',
    description: 'A page for a topic: where to start, the key notes, and the questions still open.',
    category: 'Topic maps',
    tags: ['topic', 'map'],
    suggestedTitle: () => 'Topic -',
    content: ({ title }) => `# ${title}

## Overview
-

## Start Here
-

## Key Notes
-

## Related Topics
- [[ ]]

## Questions
-

## Maintenance
- Last reviewed:
- What is missing:
`,
  },
  {
    id: 'zettel',
    group: 'Knowledge',
    title: 'Atomic note',
    description: 'One idea per note with context, claim, evidence, and links.',
    category: 'Atomic notes',
    tags: ['idea', 'note'],
    suggestedTitle: () => 'Idea -',
    content: ({ title }) => `# ${title}

## Idea
Write one clear idea in your own words.

## Context
-

## Evidence / Example
-

## Why It Matters
-

## Links
- Supports:
- Contradicts:
- Related:
`,
  },
  {
    id: 'book-notes',
    group: 'Knowledge',
    title: 'Book Notes',
    description: 'Bibliographic info, thesis, chapter notes, quotes, and actions.',
    category: 'Books',
    tags: ['book', 'reading'],
    suggestedTitle: () => 'Book -',
    content: ({ title }) => `# ${title}

Author:
Status: To Read / Reading / Finished
Started:
Finished:

## One-Sentence Summary
-

## Core Thesis
-

## Chapter Notes
-

## Best Quotes
>

## Ideas To Reuse
-

## Actions
- [ ]
`,
  },
  {
    // Two templates for the work that had none: a lecture to write down and a chapter to draft. Both ask for a source
    // and a quotation, because a note taken from something has to say what it was taken from.
    id: 'lecture-notes',
    group: 'Knowledge',
    title: 'Lecture Notes',
    description: 'Source, the three main points, quotations with a place in the source, and what to read next.',
    category: 'Study',
    tags: ['lecture', 'study'],
    suggestedTitle: (ctx) => titleWithDate('Lecture', ctx),
    content: ({ title, localDate }) => `# ${title}

Source:
Given by:
Date: ${localDate}

## In One Sentence
-

## Main Points
1.
2.
3.

## Definitions
-

## Quotes
>
Where in the source:

## Questions Left Open
-

## What To Read Next
-
`,
  },
  {
    id: 'chapter-draft',
    group: 'Knowledge',
    title: 'Chapter',
    description: 'A chapter of prose: what it has to do, the draft itself, and what is left to fix.',
    category: 'Writing',
    tags: ['writing', 'chapter'],
    suggestedTitle: (ctx) => titleWithDate('Chapter', ctx),
    content: ({ title }) => `# ${title}

## What This Chapter Has To Do
-

## Draft


## Left To Fix
- [ ]

## Links
-
`,
  },
  {
    id: 'article-review',
    group: 'Knowledge',
    title: 'Article / Paper Review',
    description: 'Structured capture for papers, essays, reports, and links from the web.',
    category: 'Reading',
    tags: ['article', 'paper'],
    suggestedTitle: () => 'Review -',
    content: ({ title, localDate }) => `# ${title}

Captured: ${localDate}
Source:
Author:
URL:

## TL;DR
-

## Key Claims
-

## Evidence
-

## Useful Details
-

## My Take
-

## Links
-
`,
  },
  {
    id: 'person-note',
    group: 'People',
    title: 'Person',
    description: 'People CRM note: context, relationship, projects, promises, and follow-ups.',
    category: 'People',
    tags: ['person'],
    suggestedTitle: () => 'Person -',
    content: ({ title }) => `# ${title}

Role:
Organization:
Contact:
Last Contact:

## Context
-

## Projects / Topics
-

## Preferences
-

## Promises
- [ ]

## Conversation Log
-

## Follow-up
- [ ]
`,
  },
  {
    id: 'learning-plan',
    group: 'Personal',
    title: 'Learning Plan',
    description: 'Define a skill, curriculum, practice loop, resources, and milestones.',
    category: 'Learning',
    tags: ['learning'],
    suggestedTitle: () => 'Learning Plan -',
    content: ({ title }) => `# ${title}

Skill:
Why:
Target Level:

## Curriculum
1.
2.
3.

## Practice Loop
- Frequency:
- Exercise:
- Feedback:

## Resources
-

## Milestones
- [ ]

## Notes
-
`,
  },
  {
    id: 'postmortem',
    group: 'Work',
    title: 'Postmortem',
    description: 'Incident or project retro: impact, timeline, causes, actions, and prevention.',
    category: 'Reviews',
    tags: ['postmortem', 'retro'],
    suggestedTitle: () => 'Postmortem -',
    content: ({ title, localDate }) => `# ${title}

Date: ${localDate}
Status:
Severity:

## Summary
-

## Impact
-

## Timeline
-

## Root Causes
-

## What Went Well
-

## What Went Wrong
-

## Action Items
- [ ] Owner - Action - Due
`,
  },
  {
    id: 'status-update',
    group: 'Work',
    title: 'Status Update',
    description: 'What got done, what is next, blockers, and the decision you need from others.',
    category: 'Status',
    tags: ['status', 'standup'],
    suggestedTitle: (ctx) => titleWithDate('Status', ctx),
    content: ({ title, localDate }) => `# ${title}

Date: ${localDate}
Period:
Project:

## Done
-

## Next
- [ ]

## Blockers
-

## Decisions Needed
-
`,
  },
  {
    id: 'design-doc',
    group: 'Work',
    title: 'Design Doc (RFC)',
    description: 'Problem, goals, non-goals, proposal, alternatives, risks, and rollout plan.',
    category: 'Design',
    tags: ['design', 'rfc'],
    suggestedTitle: () => 'RFC -',
    content: ({ title, localDate }) => `# ${title}

Status: Draft
Author:
Reviewers:
Date: ${localDate}

## Problem
What is broken or missing, and who feels it?

## Goals
-

## Non-goals
-

## Proposal
Describe the chosen approach in a few paragraphs.

## Alternatives
1.
2.

## Risks
-

## Rollout
- [ ] Step - Owner - Due
`,
  },
  {
    id: 'bug-report',
    group: 'Work',
    title: 'Bug Report',
    description: 'Steps to reproduce, expected and actual behavior, environment, and impact.',
    category: 'Bugs',
    tags: ['bug'],
    suggestedTitle: () => 'Bug -',
    content: ({ title, localDate }) => `# ${title}

Date: ${localDate}
Severity:
Environment:
Version:

## Steps to Reproduce
1.
2.
3.

## Expected
-

## Actual
-

## Impact
- Who is affected:
- How often:

## Workaround
-

## Notes
-
`,
  },
  {
    id: 'client-call',
    group: 'Work',
    title: 'Client Call',
    description: 'Client goals, pain points, what we heard, decisions, and next steps with owners.',
    category: 'Clients',
    tags: ['client', 'meeting'],
    suggestedTitle: (ctx) => titleWithDate('Client Call', ctx),
    content: ({ title, localDate, time }) => `# ${title}

Date: ${localDate}
Time: ${time}
Client:
Participants:

## Goals
-

## Pain Points
-

## What We Heard
-

## Decisions
-

## Next Steps
- [ ] Task - Owner - Due
`,
  },
  {
    id: 'interview-notes',
    group: 'Work',
    title: 'Interview Notes',
    description: 'Candidate, role, scored criteria, evidence from the interview, and the hiring decision.',
    category: 'Hiring',
    tags: ['interview', 'hiring'],
    suggestedTitle: (ctx) => titleWithDate('Interview', ctx),
    content: ({ title, localDate, time }) => `# ${title}

Date: ${localDate}
Time: ${time}
Candidate:
Role:
Interviewers:

## Criteria (1-5)
- Skills:
- Problem solving:
- Communication:
- Team fit:

## Evidence
-

## Strengths
-

## Concerns
-

## Questions Asked
-

## Decision
- [ ] Hire
- [ ] No hire
- [ ] Another round needed

## Notes
-
`,
  },
  {
    id: 'okr-review',
    group: 'Planning',
    title: 'OKR Review',
    description: 'Objectives, key results with progress, what worked, what did not, and changes for the next period.',
    category: 'Goals',
    tags: ['okr', 'goals'],
    suggestedTitle: () => 'OKR Review -',
    content: ({ title, localDate }) => `# ${title}

Date: ${localDate}
Period:
Owner:

## Objectives
### 1.
- Key result 1 (progress %):
- Key result 2 (progress %):

## What Worked
-

## What Did Not
-

## Changes for Next Period
-

## Decisions
- [ ] Owner - Action - Due
`,
  },
  {
    id: 'eisenhower-matrix',
    group: 'Planning',
    title: 'Eisenhower Matrix',
    description: 'Prioritize tasks by urgency and importance: do, schedule, delegate, eliminate.',
    category: 'Planning',
    tags: ['planning', 'priority'],
    suggestedTitle: (ctx) => titleWithDate('Eisenhower', ctx),
    content: ({ title, localDate }) => `# ${title}

Date: ${localDate}

## Do Now
Urgent and important.
- [ ]

## Schedule
Important, not urgent.
- [ ] Task - Date

## Delegate
Urgent, not important.
- [ ] Task - Person

## Eliminate
Neither urgent nor important.
-

## Review Notes
- What should move to Schedule before it becomes urgent?
- What can be removed entirely?
`,
  },
  {
    id: 'gtd-clarify',
    group: 'Planning',
    title: 'GTD Clarify',
    description: 'Turn raw inbox items into next actions, projects, waiting-for, someday, or reference.',
    category: 'GTD',
    tags: ['gtd', 'inbox'],
    suggestedTitle: (ctx) => titleWithDate('GTD Clarify', ctx),
    content: ({ localDate }) => `# GTD Clarify

Date: ${localDate}

## Inbox Items
-

## Next Actions
- [ ]

## Projects
-

## Waiting For
- [ ] Item - Person - Since

## Someday / Maybe
-

## Reference
-
`,
  },
  {
    id: 'monthly-budget',
    group: 'Life',
    title: 'Monthly Budget',
    description: 'Simple monthly money plan for income, expenses, savings, and subscriptions.',
    category: 'Finance',
    tags: ['budget', 'finance'],
    suggestedTitle: (ctx) => titleWithDate('Budget', ctx),
    content: ({ title, monthLabel }) => `# ${title}

Month: ${monthLabel}

## Income
| Source | Amount | Notes |
| --- | ---: | --- |
|  |  |  |

## Fixed Expenses
| Category | Amount | Due | Paid |
| --- | ---: | --- | --- |
| Rent / Mortgage |  |  | [ ] |
| Utilities |  |  | [ ] |
| Subscriptions |  |  | [ ] |

## Variable Expenses
| Category | Planned | Actual |
| --- | ---: | ---: |
| Groceries |  |  |
| Transport |  |  |
| Health |  |  |

## Savings Goals
- [ ] Goal - Amount

## Month Notes
-
`,
  },
  {
    id: 'subscription-tracker',
    group: 'Life',
    title: 'Subscription Tracker',
    description: 'Track recurring payments, renewal dates, value, and cancellation decisions.',
    category: 'Finance',
    tags: ['subscriptions', 'finance'],
    suggestedTitle: () => 'Subscriptions',
    content: ({ localDate }) => `# Subscriptions

Updated: ${localDate}

| Service | Cost | Period | Renewal | Keep? | Notes |
| --- | ---: | --- | --- | --- | --- |
|  |  | Monthly |  | [ ] |  |

## Review
- What did I forget I was paying for?
- What can be cancelled before renewal?
- What should be downgraded or shared?
`,
  },
  {
    id: 'meal-plan',
    group: 'Household',
    title: 'Meal Plan + Groceries',
    description: 'Plan meals, reuse ingredients, and build a shopping list for the week.',
    category: 'Food',
    tags: ['meal-plan', 'groceries'],
    suggestedTitle: (ctx) => titleWithDate('Meal Plan', ctx),
    content: ({ localDate }) => `# Meal Plan

Week of ${localDate}

## Meals
| Day | Breakfast | Lunch | Dinner |
| --- | --- | --- | --- |
| Monday |  |  |  |
| Tuesday |  |  |  |
| Wednesday |  |  |  |
| Thursday |  |  |  |
| Friday |  |  |  |
| Weekend |  |  |  |

## Grocery List
### Produce
- [ ]

### Protein
- [ ]

### Pantry
- [ ]

### Household
- [ ]

## Prep
- [ ]
`,
  },
  {
    id: 'recipe-card',
    group: 'Household',
    title: 'Recipe Card',
    description: 'A reusable recipe note with ingredients, steps, timing, and improvements.',
    category: 'Recipes',
    tags: ['recipe', 'food'],
    suggestedTitle: () => 'Recipe -',
    content: ({ title }) => `# ${title}

Servings:
Prep time:
Cook time:

## Ingredients
-

## Steps
1.
2.
3.

## Notes
- What worked:
- What to change:

## Pairings
-
`,
  },
  {
    id: 'travel-plan',
    group: 'Life',
    title: 'Travel Plan',
    description: 'Plan route, lodging, documents, budget, activities, and daily itinerary.',
    category: 'Travel',
    tags: ['travel', 'planning'],
    suggestedTitle: () => 'Trip -',
    content: ({ title }) => `# ${title}

Destination:
Dates:
People:

## Essentials
- [ ] Tickets
- [ ] Accommodation
- [ ] Insurance
- [ ] Documents

## Budget
| Category | Estimate | Actual |
| --- | ---: | ---: |
| Transport |  |  |
| Stay |  |  |
| Food |  |  |
| Activities |  |  |

## Itinerary
### Day 1
-

### Day 2
-

## Ideas
-
`,
  },
  {
    id: 'packing-list',
    group: 'Household',
    title: 'Packing List',
    description: 'Reusable trip packing checklist grouped by documents, clothes, tech, and health.',
    category: 'Travel',
    tags: ['packing', 'travel'],
    suggestedTitle: () => 'Packing List',
    content: () => `# Packing List

## Documents
- [ ] Passport / ID
- [ ] Tickets
- [ ] Insurance
- [ ] Reservations

## Clothes
- [ ]

## Tech
- [ ] Phone charger
- [ ] Laptop charger
- [ ] Power bank

## Health
- [ ] Medication
- [ ] First aid

## Home Before Leaving
- [ ] Trash
- [ ] Plants
- [ ] Windows
- [ ] Keys
`,
  },
  {
    id: 'home-maintenance',
    group: 'Household',
    title: 'Home Maintenance',
    description: 'Track household maintenance, chores, repairs, warranties, and next dates.',
    category: 'Home',
    tags: ['home', 'maintenance'],
    suggestedTitle: (ctx) => titleWithDate('Home Maintenance', ctx),
    content: ({ localDate }) => `# Home Maintenance

Updated: ${localDate}

## This Week
- [ ]

## Repairs
| Item | Problem | Next step | Owner |
| --- | --- | --- | --- |
|  |  |  |  |

## Recurring Maintenance
| Task | Frequency | Last done | Next |
| --- | --- | --- | --- |
| Filters | Monthly |  |  |
| Deep clean | Monthly |  |  |

## Purchases Needed
- [ ]

## Notes
-
`,
  },
  {
    id: 'health-log',
    group: 'Life',
    title: 'Health Log',
    description: 'Daily health snapshot for sleep, energy, symptoms, movement, and notes.',
    category: 'Health',
    tags: ['health', 'log'],
    suggestedTitle: (ctx) => titleWithDate('Health', ctx),
    content: ({ localDate }) => `# Health Log

Date: ${localDate}

## Snapshot
- Sleep:
- Energy:
- Mood:
- Stress:

## Movement
-

## Food / Water
-

## Symptoms
-

## Medication / Supplements
- [ ]

## Notes for Doctor / Future Me
-
`,
  },
  {
    id: 'habit-tracker',
    group: 'Life',
    title: 'Habit Tracker',
    description: 'Simple weekly habit checklist with reflection and adjustment prompts.',
    category: 'Habits',
    tags: ['habits', 'weekly'],
    suggestedTitle: (ctx) => titleWithDate('Habits', ctx),
    content: ({ localDate }) => `# Habit Tracker

Week of ${localDate}

| Habit | Mon | Tue | Wed | Thu | Fri | Sat | Sun |
| --- | --- | --- | --- | --- | --- | --- | --- |
|  | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |

## What helped?
-

## What got in the way?
-

## Next adjustment
-
`,
  },
  {
    id: 'shopping-wishlist',
    group: 'Household',
    title: 'Shopping Wishlist',
    description: 'Capture wants before buying: need, budget, alternatives, and wait-until date.',
    category: 'Shopping',
    tags: ['shopping', 'wishlist'],
    suggestedTitle: () => 'Wishlist',
    content: () => `# Shopping Wishlist

| Item | Why | Price | Priority | Wait until |
| --- | --- | ---: | --- | --- |
|  |  |  | Low / Medium / High |  |

## Before Buying
- Do I already own something that solves this?
- Can I borrow, repair, or buy used?
- What happens if I wait 30 days?

## Approved Purchases
- [ ]
`,
  },
  {
    id: 'home-dashboard',
    group: 'System',
    title: 'Personal Dashboard',
    description: 'A lightweight hub for priorities, active projects, waiting-for, and important links.',
    category: 'Home',
    tags: ['dashboard'],
    suggestedTitle: () => 'Home Dashboard',
    content: ({ localDate }) => `# Home Dashboard

Updated: ${localDate}

## Now
-

## Active Projects
- [[ ]]

## Waiting For
- [ ]

## Important Links
- [[ ]]

## Areas To Review
-

## Inbox
-
`,
  },
];

const approachDefinitions = {
  planning: {
    title: 'Planning Systems',
    description: 'GTD, Eisenhower, periodic reviews, and lightweight execution rituals.',
  },
  knowledge: {
    title: 'Knowledge Work',
    description: 'Chapter drafts, lecture notes, book notes, research and atomic notes.',
  },
  work: {
    title: 'Workflows',
    description: 'Meetings, projects, decisions, postmortems, and focused work sessions.',
  },
  life: {
    title: 'Life OS',
    description: 'Personal planning across health, money, habits, travel, and goals.',
  },
  household: {
    title: 'Household',
    description: 'Everyday home notes for meals, groceries, packing, maintenance, and purchases.',
  },
  system: {
    title: 'System Hubs',
    description: 'Dashboards and home notes that connect the rest of the workspace.',
  },
};

const ruApproachDefinitions = {
  planning: {
    title: 'Системы планирования',
    description: 'GTD, матрица Эйзенхауэра, периодические обзоры и лёгкие ритуалы исполнения.',
  },
  knowledge: {
    title: 'Работа со знаниями',
    description: 'Главы, конспекты, заметки по книгам, исследовательские и атомарные заметки.',
  },
  work: {
    title: 'Рабочие процессы',
    description: 'Встречи, проекты, решения, постмортемы и фокусированные рабочие сессии.',
  },
  life: {
    title: 'Личная жизнь',
    description: 'Личное планирование: здоровье, деньги, привычки, поездки и цели.',
  },
  household: {
    title: 'Быт',
    description: 'Повседневные домашние заметки: еда, покупки, поездки, обслуживание и дела.',
  },
  system: {
    title: 'Системные хабы',
    description: 'Дашборды и домашние заметки, связывающие рабочее пространство.',
  },
};

const templateApproaches = {
  'daily-note': 'planning',
  'weekly-review': 'planning',
  'eisenhower-matrix': 'planning',
  'gtd-clarify': 'planning',
  'meeting-note': 'work',
  'one-on-one': 'work',
  'project-brief': 'work',
  'work-session': 'work',
  'decision-record': 'work',
  postmortem: 'work',
  'status-update': 'work',
  'design-doc': 'work',
  'bug-report': 'work',
  'client-call': 'work',
  'interview-notes': 'work',
  'okr-review': 'planning',
  'research-note': 'knowledge',
  'topic-moc': 'knowledge',
  zettel: 'knowledge',
  'book-notes': 'knowledge',
  'lecture-notes': 'knowledge',
  'chapter-draft': 'knowledge',
  'article-review': 'knowledge',
  'person-note': 'life',
  'learning-plan': 'life',
  'monthly-budget': 'life',
  'subscription-tracker': 'life',
  'travel-plan': 'life',
  'health-log': 'life',
  'habit-tracker': 'life',
  'meal-plan': 'household',
  'recipe-card': 'household',
  'packing-list': 'household',
  'home-maintenance': 'household',
  'shopping-wishlist': 'household',
  'home-dashboard': 'system',
};

const ruTemplateTranslations = {
  'daily-note': {
    group: 'Журнал',
    title: 'Дневная заметка',
    description: 'Фокус дня, быстрый журнал, задачи, благодарность и заметки, созданные сегодня.',
    category: 'Дневник',
    tags: ['день', 'дневник'],
    suggestedTitle: (ctx) => titleWithDate('День', ctx),
    content: ({ localDate, time }) => `# Дневная заметка

Дата: ${localDate}
Начато: ${time}

## Фокус
-

## Задачи
- [ ]

## Быстрый журнал
-

## Заметки, созданные сегодня
-

## Благодарность
-

## Завершение дня
- Что продвинулось:
- Что требует внимания завтра:
`,
  },
  'weekly-review': {
    group: 'Журнал',
    title: 'Еженедельный обзор',
    description: 'Итоги, открытые вопросы, победы, уроки и приоритеты следующей недели.',
    category: 'Обзоры',
    tags: ['неделя', 'обзор'],
    suggestedTitle: (ctx) => titleWithDate('Еженедельный обзор', ctx),
    content: ({ localDate }) => `# Еженедельный обзор

Неделя от ${localDate}

## Победы
-

## Завершено
-

## Открытые вопросы
- [ ]

## Уроки
-

## Люди, с кем нужно связаться
-

## Приоритеты следующей недели
1.
2.
3.
`,
  },
  'meeting-note': {
    group: 'Работа',
    title: 'Заметка встречи',
    description: 'Повестка, участники, решения, заметки и задачи с ответственными.',
    category: 'Встречи',
    tags: ['встреча'],
    suggestedTitle: (ctx) => titleWithDate('Встреча', ctx),
    content: ({ title, localDate, time }) => `# ${title}

Дата: ${localDate}
Время: ${time}
Проект:
Участники:

## Повестка
-

## Заметки
-

## Решения
-

## Действия
- [ ] Задача - Ответственный - Срок

## Продолжение
-
`,
  },
  'one-on-one': {
    group: 'Работа',
    title: 'Встреча 1:1',
    description: 'Лёгкий шаблон для контекста, повестки, обратной связи и договорённостей.',
    category: 'Люди',
    tags: ['встреча', 'тет-а-тет'],
    // «Встреча 1-1», а не «1-1»: по-русски название говорило одно и то же слово в двух языках, и
    // проверка перевода проходила только потому, что дата была записана по-разному.
    suggestedTitle: (ctx) => titleWithDate('Встреча 1-1', ctx),
    content: ({ localDate }) => `# 1:1

Дата: ${localDate}
Человек:
Контекст:

## Обновления собеседника
-

## Мои обновления
-

## Вопросы
-

## Обратная связь
-

## Договорённости
- [ ]
`,
  },
  'project-brief': {
    group: 'Работа',
    title: 'Бриф проекта',
    description: 'Результат, рамки, участники, этапы, риски и критерии успеха.',
    category: 'Проекты',
    tags: ['проект'],
    suggestedTitle: () => 'Бриф проекта',
    content: ({ title, localDate }) => `# ${title}

Создано: ${localDate}
Статус: Черновик
Владелец:

## Результат
Что должно стать правдой после завершения проекта?

## Почему сейчас
-

## Рамки
### Входит
-

### Не входит
-

## Участники
-

## Этапы
- [ ]

## Риски
-

## Критерии успеха
-

## Связанные заметки
-
`,
  },
  'work-session': {
    group: 'Работа',
    title: 'Рабочая сессия',
    description: 'Фокусированный рабочий блок с намерением, ограничениями, журналом и следующим шагом.',
    category: 'Рабочие сессии',
    tags: ['сессия', 'работа'],
    suggestedTitle: (ctx) => titleWithDate('Рабочая сессия', ctx),
    content: ({ localDate, time }) => `# Рабочая сессия

Дата: ${localDate}
Начато: ${time}
Проект:

## Намерение
-

## Ограничения
-

## Журнал сессии
-

## Результат
-

## Следующий шаг
- [ ]
`,
  },
  'decision-record': {
    group: 'Работа',
    title: 'Запись решения',
    description: 'Контекст, варианты, решение, компромиссы и дата пересмотра.',
    category: 'Решения',
    tags: ['решение', 'архитектура'],
    suggestedTitle: () => 'Решение -',
    content: ({ title, localDate }) => `# ${title}

Дата: ${localDate}
Статус: Предложено
Владелец:

## Контекст
-

## Рассмотренные варианты
1.
2.
3.

## Решение
-

## Последствия
### Плюсы
-

### Минусы / компромиссы
-

## Пересмотр
Дата:
Сигнал:
`,
  },
  'research-note': {
    group: 'Знания',
    title: 'Исследовательская заметка',
    description: 'Вопрос исследования, источники, факты, выводы и уровень уверенности.',
    category: 'Исследования',
    tags: ['исследование'],
    suggestedTitle: () => 'Исследование -',
    content: ({ title, localDate }) => `# ${title}

Дата: ${localDate}
Вопрос:
Уверенность: Низкая / Средняя / Высокая

## Почему это важно
-

## Источники
-

## Факты
-

## Выводы
-

## Открытые вопросы
-

## Что читать дальше
-
`,
  },
  'topic-moc': {
    group: 'Знания',
    title: 'Тема (оглавление)',
    description: 'Страница по теме: с чего начать, ключевые заметки и открытые вопросы.',
    category: 'Темы',
    tags: ['тема', 'оглавление'],
    suggestedTitle: () => 'Тема -',
    content: ({ title }) => `# ${title}

## Обзор
-

## Начать здесь
-

## Ключевые заметки
-

## Связанные темы
- [[ ]]

## Вопросы
-

## Обслуживание
- Последний обзор:
- Чего не хватает:
`,
  },
  zettel: {
    group: 'Знания',
    title: 'Атомарная заметка',
    description: 'Одна идея на заметку: контекст, тезис, доказательства и связи.',
    category: 'Атомарные заметки',
    tags: ['идея', 'заметка'],
    suggestedTitle: () => 'Идея -',
    content: ({ title }) => `# ${title}

## Идея
Сформулируйте одну ясную мысль своими словами.

## Контекст
-

## Доказательство / пример
-

## Почему это важно
-

## Связи
- Поддерживает:
- Противоречит:
- Связано:
`,
  },
  'book-notes': {
    group: 'Знания',
    title: 'Заметки по книге',
    description: 'Библиография, тезис, заметки по главам, цитаты и действия.',
    category: 'Книги',
    tags: ['книга', 'чтение'],
    suggestedTitle: () => 'Книга -',
    content: ({ title }) => `# ${title}

Автор:
Статус: Хочу прочитать / Читаю / Прочитано
Начато:
Завершено:

## Краткое резюме
-

## Главный тезис
-

## Заметки по главам
-

## Лучшие цитаты
>

## Идеи для применения
-

## Действия
- [ ]
`,
  },
  'lecture-notes': {
    group: 'Знания',
    title: 'Конспект',
    description: 'Источник, три главные мысли, цитаты с местом в источнике и что читать дальше.',
    category: 'Учёба',
    tags: ['лекция', 'учёба'],
    suggestedTitle: (ctx) => titleWithDate('Лекция', ctx),
    content: ({ title, localDate }) => `# ${title}

Источник:
Кто читал:
Дата: ${localDate}

## Одной фразой
-

## Главные мысли
1.
2.
3.

## Определения
-

## Цитаты
>
Место в источнике:

## Открытые вопросы
-

## Что читать дальше
-
`,
  },
  'chapter-draft': {
    group: 'Знания',
    title: 'Глава',
    description: 'Глава прозы: что она должна сделать, сам черновик и что осталось поправить.',
    category: 'Текст',
    tags: ['текст', 'глава'],
    suggestedTitle: (ctx) => titleWithDate('Глава', ctx),
    content: ({ title }) => `# ${title}

## Что эта глава должна сделать
-

## Черновик


## Что осталось поправить
- [ ]

## Связи
-
`,
  },
  'article-review': {
    group: 'Знания',
    title: 'Обзор статьи / работы',
    description: 'Структура для статей, эссе, отчётов и ссылок из интернета.',
    category: 'Чтение',
    tags: ['статья', 'обзор'],
    suggestedTitle: () => 'Обзор -',
    content: ({ title, localDate }) => `# ${title}

Сохранено: ${localDate}
Источник:
Автор:
URL:

## Кратко
-

## Ключевые тезисы
-

## Доказательства
-

## Полезные детали
-

## Моя оценка
-

## Связи
-
`,
  },
  'person-note': {
    group: 'Люди',
    title: 'Человек',
    description: 'Личная заметка о человеке: контекст, отношения, проекты, обещания и следующие шаги.',
    category: 'Люди',
    tags: ['человек'],
    suggestedTitle: () => 'Человек -',
    content: ({ title }) => `# ${title}

Роль:
Организация:
Контакт:
Последний контакт:

## Контекст
-

## Проекты / темы
-

## Предпочтения
-

## Обещания
- [ ]

## Журнал разговоров
-

## Следующие шаги
- [ ]
`,
  },
  'learning-plan': {
    group: 'Личное',
    title: 'План обучения',
    description: 'Определите навык, программу, практику, ресурсы и этапы.',
    category: 'Обучение',
    tags: ['обучение'],
    suggestedTitle: () => 'План обучения -',
    content: ({ title }) => `# ${title}

Навык:
Зачем:
Целевой уровень:

## Программа
1.
2.
3.

## Практика
- Частота:
- Упражнение:
- Обратная связь:

## Ресурсы
-

## Этапы
- [ ]

## Заметки
-
`,
  },
  postmortem: {
    group: 'Работа',
    title: 'Постмортем',
    description: 'Разбор инцидента или проекта: влияние, таймлайн, причины, действия и профилактика.',
    category: 'Обзоры',
    tags: ['постмортем', 'ретро'],
    suggestedTitle: () => 'Постмортем -',
    content: ({ title, localDate }) => `# ${title}

Дата: ${localDate}
Статус:
Критичность:

## Резюме
-

## Влияние
-

## Таймлайн
-

## Корневые причины
-

## Что сработало хорошо
-

## Что пошло не так
-

## Действия
- [ ] Ответственный - Действие - Срок
`,
  },
  'status-update': {
    group: 'Работа',
    title: 'Статус',
    description: 'Что сделано, что дальше, блокеры и решение, которое нужно от других.',
    category: 'Статус',
    tags: ['статус', 'стендап'],
    suggestedTitle: (ctx) => titleWithDate('Статус', ctx),
    content: ({ title, localDate }) => `# ${title}

Дата: ${localDate}
Период:
Проект:

## Сделано
-

## Дальше
- [ ]

## Блокеры
-

## Нужны решения
-
`,
  },
  'design-doc': {
    group: 'Работа',
    title: 'Технический документ (RFC)',
    description: 'Проблема, цели, не-цели, предложение, альтернативы, риски и план внедрения.',
    category: 'Дизайн',
    tags: ['дизайн', 'тз'],
    suggestedTitle: () => 'Технический документ -',
    content: ({ title, localDate }) => `# ${title}

Статус: Черновик
Автор:
Ревьюеры:
Дата: ${localDate}

## Проблема
Что сломано или отсутствует и кто от этого страдает?

## Цели
-

## Не-цели
-

## Предложение
Опишите выбранный подход в нескольких абзацах.

## Альтернативы
1.
2.

## Риски
-

## Внедрение
- [ ] Шаг - Владелец - Срок
`,
  },
  'bug-report': {
    group: 'Работа',
    title: 'Баг-репорт',
    description: 'Шаги воспроизведения, ожидаемое и фактическое поведение, окружение и влияние.',
    category: 'Баги',
    tags: ['баг'],
    suggestedTitle: () => 'Баг -',
    content: ({ title, localDate }) => `# ${title}

Дата: ${localDate}
Серьёзность:
Окружение:
Версия:

## Шаги воспроизведения
1.
2.
3.

## Ожидалось
-

## Фактически
-

## Влияние
- Кого затронуло:
- Как часто:

## Обходной путь
-

## Заметки
-
`,
  },
  'client-call': {
    group: 'Работа',
    title: 'Созвон с клиентом',
    description: 'Цели клиента, болевые точки, что услышали, решения и следующие шаги с владельцами.',
    category: 'Клиенты',
    tags: ['клиент', 'встреча'],
    suggestedTitle: (ctx) => titleWithDate('Созвон с клиентом', ctx),
    content: ({ title, localDate, time }) => `# ${title}

Дата: ${localDate}
Время: ${time}
Клиент:
Участники:

## Цели
-

## Болевые точки
-

## Что услышали
-

## Решения
-

## Следующие шаги
- [ ] Задача - Владелец - Срок
`,
  },
  'interview-notes': {
    group: 'Работа',
    title: 'Интервью',
    description: 'Кандидат, роль, оценки по критериям, факты из интервью и решение по найму.',
    category: 'Найм',
    tags: ['интервью', 'найм'],
    suggestedTitle: (ctx) => titleWithDate('Интервью', ctx),
    content: ({ title, localDate, time }) => `# ${title}

Дата: ${localDate}
Время: ${time}
Кандидат:
Роль:
Интервьюеры:

## Критерии (1-5)
- Навыки:
- Решение задач:
- Коммуникация:
- Соответствие команде:

## Факты
-

## Сильные стороны
-

## Сомнения
-

## Заданные вопросы
-

## Решение
- [ ] Нанять
- [ ] Не нанимать
- [ ] Нужен ещё один раунд

## Заметки
-
`,
  },
  'okr-review': {
    group: 'Планирование',
    title: 'Обзор целей (OKR)',
    description: 'Цели, ключевые результаты с прогрессом, что сработало, что нет и что меняем в следующем периоде.',
    category: 'Цели',
    tags: ['цели', 'квартал'],
    suggestedTitle: () => 'OKR -',
    content: ({ title, localDate }) => `# ${title}

Дата: ${localDate}
Период:
Ответственный:

## Цели
### 1.
- Ключевой результат 1 (прогресс %):
- Ключевой результат 2 (прогресс %):

## Что сработало
-

## Что не сработало
-

## Что меняем в следующем периоде
-

## Решения
- [ ] Владелец - Действие - Срок
`,
  },
  'eisenhower-matrix': {
    group: 'Планирование',
    title: 'Матрица Эйзенхауэра',
    description: 'Приоритизация задач по срочности и важности: сделать, запланировать, делегировать, убрать.',
    category: 'Планирование',
    tags: ['план', 'приоритет'],
    suggestedTitle: (ctx) => titleWithDate('Эйзенхауэр', ctx),
    content: ({ title, localDate }) => `# ${title}

Дата: ${localDate}

## Сделать сейчас
Срочно и важно.
- [ ]

## Запланировать
Важно, но не срочно.
- [ ] Задача - Дата

## Делегировать
Срочно, но не важно.
- [ ] Задача - Человек

## Убрать
Не срочно и не важно.
-

## Заметки обзора
- Что стоит запланировать, пока это не стало срочным?
- Что можно полностью удалить?
`,
  },
  'gtd-clarify': {
    group: 'Планирование',
    title: 'GTD-разбор входящих',
    description: 'Превратить сырые входящие в следующие действия, проекты, ожидания, «когда-нибудь» или справку.',
    category: 'Входящие',
    tags: ['разбор', 'входящие'],
    suggestedTitle: (ctx) => titleWithDate('GTD-разбор', ctx),
    content: ({ localDate }) => `# GTD-разбор входящих

Дата: ${localDate}

## Входящие
-

## Следующие действия
- [ ]

## Проекты
-

## Ожидаю
- [ ] Что - От кого - С какого дня

## Когда-нибудь / возможно
-

## Справка
-
`,
  },
  'monthly-budget': {
    group: 'Личное',
    title: 'Месячный бюджет',
    description: 'Простой финансовый план месяца: доходы, расходы, накопления и подписки.',
    category: 'Финансы',
    tags: ['бюджет', 'финансы'],
    suggestedTitle: (ctx) => titleWithDate('Бюджет', ctx),
    content: ({ title, monthLabel }) => `# ${title}

Месяц: ${monthLabel}

## Доходы
| Источник | Сумма | Заметки |
| --- | ---: | --- |
|  |  |  |

## Постоянные расходы
| Категория | Сумма | Дата | Оплачено |
| --- | ---: | --- | --- |
| Жильё |  |  | [ ] |
| Коммунальные |  |  | [ ] |
| Подписки |  |  | [ ] |

## Переменные расходы
| Категория | План | Факт |
| --- | ---: | ---: |
| Продукты |  |  |
| Транспорт |  |  |
| Здоровье |  |  |

## Цели накоплений
- [ ] Цель - Сумма

## Заметки месяца
-
`,
  },
  'subscription-tracker': {
    group: 'Личное',
    title: 'Трекер подписок',
    description: 'Повторяющиеся платежи, даты продления, польза и решения об отмене.',
    category: 'Финансы',
    tags: ['подписки', 'финансы'],
    suggestedTitle: () => 'Подписки',
    content: ({ localDate }) => `# Подписки

Обновлено: ${localDate}

| Сервис | Цена | Период | Продление | Оставить? | Заметки |
| --- | ---: | --- | --- | --- | --- |
|  |  | Месяц |  | [ ] |  |

## Обзор
- За что я забыл, что плачу?
- Что можно отменить до продления?
- Что можно понизить или разделить?
`,
  },
  'meal-plan': {
    group: 'Быт',
    title: 'План питания + покупки',
    description: 'План еды на неделю, повторное использование ингредиентов и список покупок.',
    category: 'Еда',
    tags: ['питание', 'покупки'],
    suggestedTitle: (ctx) => titleWithDate('Питание', ctx),
    content: ({ localDate }) => `# План питания

Неделя от ${localDate}

## Еда
| День | Завтрак | Обед | Ужин |
| --- | --- | --- | --- |
| Понедельник |  |  |  |
| Вторник |  |  |  |
| Среда |  |  |  |
| Четверг |  |  |  |
| Пятница |  |  |  |
| Выходные |  |  |  |

## Список покупок
### Овощи и фрукты
- [ ]

### Белок
- [ ]

### Бакалея
- [ ]

### Для дома
- [ ]

## Заготовки
- [ ]
`,
  },
  'recipe-card': {
    group: 'Быт',
    title: 'Карточка рецепта',
    description: 'Переиспользуемый рецепт с ингредиентами, шагами, временем и улучшениями.',
    category: 'Рецепты',
    tags: ['рецепт', 'еда'],
    suggestedTitle: () => 'Рецепт -',
    content: ({ title }) => `# ${title}

Порции:
Подготовка:
Готовка:

## Ингредиенты
-

## Шаги
1.
2.
3.

## Заметки
- Что получилось:
- Что изменить:

## С чем сочетать
-
`,
  },
  'travel-plan': {
    group: 'Личное',
    title: 'План поездки',
    description: 'Маршрут, жильё, документы, бюджет, активности и расписание по дням.',
    category: 'Поездки',
    tags: ['поездка', 'план'],
    suggestedTitle: () => 'Поездка -',
    content: ({ title }) => `# ${title}

Куда:
Даты:
Кто едет:

## Главное
- [ ] Билеты
- [ ] Жильё
- [ ] Страховка
- [ ] Документы

## Бюджет
| Категория | План | Факт |
| --- | ---: | ---: |
| Транспорт |  |  |
| Жильё |  |  |
| Еда |  |  |
| Активности |  |  |

## Маршрут
### День 1
-

### День 2
-

## Идеи
-
`,
  },
  'packing-list': {
    group: 'Быт',
    title: 'Список вещей',
    description: 'Переиспользуемый чеклист для поездки: документы, одежда, техника и здоровье.',
    category: 'Поездки',
    tags: ['сборы', 'поездка'],
    suggestedTitle: () => 'Список вещей',
    content: () => `# Список вещей

## Документы
- [ ] Паспорт / ID
- [ ] Билеты
- [ ] Страховка
- [ ] Брони

## Одежда
- [ ]

## Техника
- [ ] Зарядка телефона
- [ ] Зарядка ноутбука
- [ ] Пауэрбанк

## Здоровье
- [ ] Лекарства
- [ ] Аптечка

## Дом перед отъездом
- [ ] Мусор
- [ ] Растения
- [ ] Окна
- [ ] Ключи
`,
  },
  'home-maintenance': {
    group: 'Быт',
    title: 'Обслуживание дома',
    description: 'Домашние задачи, ремонт, гарантии, покупки и следующие даты.',
    category: 'Дом',
    tags: ['дом', 'уход'],
    suggestedTitle: (ctx) => titleWithDate('Дом', ctx),
    content: ({ localDate }) => `# Обслуживание дома

Обновлено: ${localDate}

## На этой неделе
- [ ]

## Ремонт
| Что | Проблема | Следующий шаг | Ответственный |
| --- | --- | --- | --- |
|  |  |  |  |

## Регулярное обслуживание
| Задача | Частота | Последний раз | Следующий |
| --- | --- | --- | --- |
| Фильтры | Ежемесячно |  |  |
| Генеральная уборка | Ежемесячно |  |  |

## Что купить
- [ ]

## Заметки
-
`,
  },
  'health-log': {
    group: 'Личное',
    title: 'Журнал здоровья',
    description: 'Ежедневный снимок: сон, энергия, симптомы, движение и заметки.',
    category: 'Здоровье',
    tags: ['здоровье', 'журнал'],
    suggestedTitle: (ctx) => titleWithDate('Здоровье', ctx),
    content: ({ localDate }) => `# Журнал здоровья

Дата: ${localDate}

## Снимок дня
- Сон:
- Энергия:
- Настроение:
- Стресс:

## Движение
-

## Еда / вода
-

## Симптомы
-

## Лекарства / добавки
- [ ]

## Заметки для врача / будущего себя
-
`,
  },
  'habit-tracker': {
    group: 'Личное',
    title: 'Трекер привычек',
    description: 'Простой недельный чеклист привычек с рефлексией и корректировкой.',
    category: 'Привычки',
    tags: ['привычки', 'неделя'],
    suggestedTitle: (ctx) => titleWithDate('Привычки', ctx),
    content: ({ localDate }) => `# Трекер привычек

Неделя от ${localDate}

| Привычка | Пн | Вт | Ср | Чт | Пт | Сб | Вс |
| --- | --- | --- | --- | --- | --- | --- | --- |
|  | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |

## Что помогло?
-

## Что мешало?
-

## Следующая корректировка
-
`,
  },
  'shopping-wishlist': {
    group: 'Быт',
    title: 'Вишлист покупок',
    description: 'Сохраняйте желания до покупки: зачем, бюджет, альтернативы и дата ожидания.',
    category: 'Покупки',
    tags: ['покупки', 'желания'],
    suggestedTitle: () => 'Вишлист',
    content: () => `# Вишлист покупок

| Вещь | Зачем | Цена | Приоритет | Подождать до |
| --- | --- | ---: | --- | --- |
|  |  |  | Низкий / Средний / Высокий |  |

## Перед покупкой
- У меня уже есть что-то, что решает эту задачу?
- Можно одолжить, починить или купить б/у?
- Что будет, если подождать 30 дней?

## Одобренные покупки
- [ ]
`,
  },
  'home-dashboard': {
    group: 'Система',
    title: 'Личный дашборд',
    description: 'Лёгкий хаб для приоритетов, активных проектов, ожиданий и важных ссылок.',
    category: 'Главная',
    tags: ['дашборд'],
    suggestedTitle: () => 'Личный дашборд',
    content: ({ localDate }) => `# Личный дашборд

Обновлено: ${localDate}

## Сейчас
-

## Активные проекты
- [[ ]]

## Ожидаю
- [ ]

## Важные ссылки
- [[ ]]

## Области для обзора
-

## Входящие
-
`,
  },
};

export function localizeTemplate(template, currentLocale = 'en') {
  const approach = templateApproaches[template.id] || 'system';
  const approachText = currentLocale === 'ru'
    ? ruApproachDefinitions[approach]
    : approachDefinitions[approach];
  const base = {
    ...template,
    approach,
    approachTitle: approachText?.title || approach,
    approachDescription: approachText?.description || '',
  };
  if (currentLocale !== 'ru') return base;
  const translation = ruTemplateTranslations[template.id];
  return translation ? { ...base, ...translation } : base;
}

export function getLocalizedTemplates(currentLocale = 'en') {
  return noteTemplates.map((template) => localizeTemplate(template, currentLocale));
}

export function getTemplateById(id, currentLocale = 'en') {
  const templates = getLocalizedTemplates(currentLocale);
  return templates.find((template) => template.id === id) || templates[0];
}

export function getTemplateContext(title, date = new Date()) {
  return context(title, date);
}

export function buildTemplateContent(template, title, date = new Date()) {
  const ctx = context(title, date);
  return template.content(ctx).trimStart();
}
