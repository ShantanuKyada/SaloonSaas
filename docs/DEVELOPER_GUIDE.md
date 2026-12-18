# Developer guide: testing and releasing screens

The platform administrator account (VSCodesLabs in the demo data) is the **developer**. A developer sees every screen of
every salon, finished or not; owners and staff see only the screens that have been released. This guide explains how to
test a screen in a real salon and how to deliver it.

## The three ideas

1. **Developer mode.** Sign in as the platform administrator, open **Platform**, and press **Open** next to a salon (or
   open the salon and choose *Open … as a developer*). You land on that salon's own home screen with the owner's menu and
   every permission. A yellow notice and a *Leave* button stay on screen; **Leave** takes you back to Platform. The choice is
   remembered for the browser tab only, so closing the tab ends it.
2. **Screen releases.** Under **Platform → Screen releases** every screen has a switch. *On* means *live*: everyone whose role
   allows it sees the screen. *Off* means *in development*: only developers can open it. Nobody else sees it in the menu,
   and typing its address shows a calm "… is not ready yet" page. Changes apply at once; people with the app already open
   catch up the next time they click or return to the tab.
3. **Where the API is concerned.** For screens whose data nothing else uses (Offers, Campaigns, Message templates and Activity
   log) the API also refuses the data while the screen is in development (`403 SCREEN_NOT_RELEASED`), so hiding is not only
   cosmetic. Screens that share endpoints with others (for example Walk-ins, Reports, Customer groups) are hidden but their
   data stays available, because blocking it would break screens that are live.

Every release decision and every time a developer opens a salon is written to the activity log with the developer's name, and
everything a developer changes inside a salon is recorded under their own name, not the owner's.

## Delivering a new screen

1. **Register it.** Add it to `packages/shared/src/screens.ts` (`SCREENS`) with `defaultStatus: 'development'` and a group and
   description for the release screen. Only set `api` if the endpoints you add are used by no other screen.
2. **Wire it in.** In `apps/web/src/app/router.tsx` give the route the key as its third argument:
   `page(() => import('…'), 'Crumb', 'my-new-screen')`. In `apps/web/src/components/layout/nav.ts` add the menu item with
   `screen: 'my-new-screen'`. The menu and the route guard then hide it from everyone but developers with no further code.
3. **Test it for real.** Deploy as usual. Nobody but you can see it. Open a pilot or demo salon as a developer, work through
   the screen with the owner's rights, and check it as other roles by signing in as them (the demo accounts are in the README).
4. **Release it.** *Platform → Screen releases*, switch the screen on, confirm. It appears for every salon whose roles allow it.
   If something goes wrong, switch it off again: the screen disappears immediately and your data is untouched.

A screen already in the catalogue is `live` by default so that nothing a salon uses today disappears. To pull one back for
more work, switch it off in the same place.

## An example in the catalogue

*Messages → Automations* was added with `defaultStatus: 'development'`: owners and staff do not see it, and the API refuses
`/notification-automations` to them, until you switch it on under *Platform → Screen releases*. Open a salon as a developer to try it first.

## Good habits

* Test in the **demo salon** (or a salon created for testing), not a customer's live salon: in developer mode you hold the
  owner's rights and what you change is real data for that salon.
* Keep the number of platform administrators small, and keep two-step sign-in on for each (it is required in production).
* A release switch is not a substitute for a code review or for tests; it is the last step after them.
