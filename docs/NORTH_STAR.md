# North Star

Status: Current
Owner: Krish Raja
Last verified: 2026-12-21

Serves: the Ikigai, through his family's lived memory: their photos and videos file, verify and name themselves, so he never has to.

> By 15 February 2027, every new photo and video Krish takes lands in the library on its own within a week, with nothing to remember.
>
> By 29 March 2027, every old photo album and VHS tape is digitised into it, with nothing lost.

Set by Krish on 18 October 2026 and rewritten by him on 23 October 2026. It is not reached yet. It is what every session in this repository works toward.

## The number

**Share of new photos and videos in the verified library within 7 days of being taken**: 100% by 15 February 2027, on a linear weekly ladder. Checkpoints: 1 Feb 2027: 70%; 15 Feb 2027: 100%. Gate 2: every old photo album and VHS tape digitised into the library by 29 March 2027, once the inventory is counted.

Ruling (Krish, 2026-12-21): "Sort out absolutely everything per your recommendation." Under it, the session that asked for a new date set this one: 15 February 2027, replacing 16 November 2026, which was missed. It starts once a capture route is live; route A in `docs/CAPTURE.md` is the recommended one. The target is unchanged.

```yaml north-star-metric
metric: "Share of new photos and videos in the verified library within 7 days of being taken"
unit: %
direction: up
target: 100
deadline: 2027-02-15
ladder_shape: linear
source: "Library ingest log against new captures on Krish's devices and cloud"
status: active
ladder:
  - [2027-01-11, 25.0]
  - [2027-01-18, 40.0]
  - [2027-01-25, 55.0]
  - [2027-02-01, 70.0]
  - [2027-02-08, 85.0]
  - [2027-02-15, 100.0]
```

Urgency (U1 to U5) is worked out every week from where the number stands against that week's target, by [the harness contract](https://github.com/krishanraja/ai-harness/blob/main/contract/north-star-metric.md). Set by Krish on 23 October 2026.

## How to use it

- Read it before any work, every session.
- Before you start, say which part of it the task moves. If the task moves nothing toward it, say so first and let Krish decide.
- Prefer the work that moves it furthest, and close each session by noting what moved.
- Only Krish changes this file. Record his ruling in the commit body as `Ruling (Krish, YYYY-MM-DD): ...`.
- When it is reached, say so and ask Krish for the next one.
