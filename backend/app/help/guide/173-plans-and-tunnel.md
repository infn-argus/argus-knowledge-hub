---
title: Floor plans by layer, and the tunnel
summary: A floor plan with what is on it, layer by layer — rooms and accesses, beamline, racks (one point each, opening their elevation), main fixed plant, other devices, cables and pipes, zones, open tickets and activities — and the tunnel along a beam path, with the hardware installed at each element and where it is.
keywords: [route, way, directions, how to get there, walk to, stairs, lift, step free, accessible, exit, tour, virtual tour, guided tour, walk, fly, guide, voice, 3D, three dimensions, beamline, beam pipe, magnet, linac, control room, workstation, desk, monitor, console, facing, rotation, relations, floor plan, plan, layers, layer, rack, room, zone, cable, pipe, ticket, activity, tunnel, beamline, s, longitudinal, beam path, where is]
order: 173
---

## A plan, layer by layer

Open a plan with **With layers** (on a place's page, under its plans, or from **On the floor plan**). The
drawing is the plan as it was uploaded; ARGUS draws the records over it and never writes on the drawing.

Turn layers on and off with the chips above the plan; your choice is remembered on this browser.

- On at first: **Rooms and accesses**, **Beamline**, **Racks**, **Main fixed plant** (klystrons, modulators,
  chillers, switchboards, UPS, air handling units…).
- Off at first: **Other devices**, **Cables and pipes**, **Zones** (radiation, fire, access), **Open tickets**
  and **Activities** (planned or under way, from yesterday to the next 30 days). Tickets and activities show as
  small counters next to the record they concern.

A **rack is one point**, a square, however many units it holds: what is mounted in it, or said to be in it, is
not drawn on its own. Click the square to open the rack's elevation. A ticket on a server in the rack is
counted on the rack.

Rooms, zones and cables come from their outlines and routes on the map, so they appear only on a plan that is
placed on the map. On a plan drawn by ARGUS a cable or pipe from another building starts at the wall it comes
through, named there, and a dot marks where it arrives. Rooms of another floor of the same building are left out.

From a record looked for — `?focus=` in the address, as the tunnel and Ask ARGUS use it — the plan opens around
it. A unit in a rack is shown as its rack, with a link that opens the rack with that unit selected.

## In 3D

**3D view** on the plan opens the same plan in three dimensions: the drawing on the floor, rooms as glass walls,
racks as cabinets with each unit at its height, front or rear, beamline, plant and devices. Drag to turn, scroll to
zoom, right-drag to move; **⟲** comes back to the whole floor, and **?** says again how to move.

The drawing takes the whole page, and what you need lies on it:

- **Show** (bottom left): what is drawn (rooms, racks, beamline, cables…), what is said about it (open tickets, names of
  what is near, restricted areas, connections) and how it is drawn (detailed shapes, low walls).
- **Tours** and **Ask**, beside it.
- **Orbit**, **Walk** and **Fly**, at the bottom.
- At the top left where you are: **←** goes back to the plan, **▾** to the other floors of the building.
- At the top right, **Find on this plan** and full screen. **Escape** leaves it, and closes whatever is open.

Click something and a card opens on the right: what it is, its open tickets, **Open the record**, **How do I get there?**
and **What it is connected to**, which also draws the connections. **✕** closes it.

The red dots are open tickets. Those close together are one dot with their number: click it to choose among them, or go
nearer and they come apart. Names appear on what is near, and on what is selected.

A **workstation** placed on the plan is drawn as its desk: the computer under it, a keyboard, and the monitors
attached to it on top, facing the person — four make a two-by-two wall. To show a control room as it is:

1. Record each monitor as an **IT Peripheral** of kind *Monitor*, with **Attached to** the workstation.
2. Place the workstation on the room's plan (its page → *Indoors* → *Place it inside*), click where its desk is,
   and set **Facing**: the way the person at the desk looks, in degrees clockwise from the top of the plan (0 up,
   90 right, 180 down, 270 left). A rack's Facing is the way its front door looks.

A click on a screen opens that monitor; on the desk or the computer, the workstation.

What is selected stands out: tinted orange, in a glowing box, under a pin that bobs above it. Opened from a record
(**In 3D** in the app, *See it in 3D* on the web), the view goes to it and selects it.

**Move it** (beside what is selected, for whoever may edit it) moves a record standing on this plan: click the floor
where it goes, turn it with **↺ 15°**, **↻ 15°** or **180°**, then **Save**. It stays in its room and on its floor;
its point and facing on the plan change, and its position on the map with them. Its height is its floor's: to put it
on another floor or in another room, use its page → *Indoors* → *Move it*. Something shown from a room's own plan
says so, and is moved on that plan; a unit moves in its rack.

The building's plan shows, where they are, what is placed on the plans of its rooms (a control room's desks, the
linac on the accelerator hall's plan), and a room's plan shows what was placed in it on the building's plan (its
racks) — when the plans are placed on the map. A room of the first floor stands on its floor, drawn as a
translucent slab at its height, with what is placed there on it.

The **beamline** is drawn the same way, very simplified: every magnet, cavity, gun, BPM, screen or dump placed on
the plan as the shape of its kind, as long as its record's *Magnetic/effective length*, at the beam's height, and
the beam pipe joining them in the order of their *s position*. Place each element at its point along the line
and set its **Facing** to the beam's direction (90 when the beam goes right on the plan); the point can be typed
in pixels in the placing form. On a plan placed on the map, the line is to scale.

**Connections** (under **Show**) draws how the records are related as coloured arcs — what powers what, what feeds, cools, controls
or connects to what. By default only those of the record you click; untick *only those of the record selected* to
see them all, and choose the types. Where a record is (its room, its rack) is shown by placing it, not as a line.

### Walking, flying and tours

**Orbit**, **Walk** and **Fly** (at the bottom) change how you move: on foot the view is at eye height; drag to look, use
the arrows or W A S D to go.

A **tour** is a list of stops with something said at each, on one or several plans. **Tours** (bottom left) lists them:
click one to follow it, then **Next**, or **Play** to let it go on by itself. **Read aloud** reads each stop, with
the best voice this computer gives the browser; choose another beside it. More natural voices can be installed (on a Mac:
System Settings → Accessibility → Spoken Content); Siri's own voices are not available to web pages.
Who may change records can make one with **New tour**: go where a stop should be, select what it is about, **Add the
view shown now as a stop**, and write what to say. It is a draft until *Shown to everyone who can read this workspace*
is ticked and it is saved.

On foot, **Next** walks you to the next stop where the ways to walk are drawn.

### How to get there

Click something on the plan or in 3D and choose **How do I get there?**, then say where from: another record, or in 3D
**From where the view is**. The way is drawn, with its length, the doors, stairs and lifts, and the other floors and buildings
it goes over. In 3D, **Walk it** takes you along. Tick **without steps** for a way with no stairs.

In red are the restricted areas it goes through. **ARGUS does not know whether you may enter them: ask before you go.** What
nobody has recorded is said too, such as whether part of the way has steps.

A way exists only where somebody has drawn it. Who may change records does so from the plan, with **Ways to walk**:

1. The plan must be placed on the map, so that its size is known.
2. **Propose them from the drawing** reads the walls and doors, when the drawing has them. Or choose **Draw** and click point
   after point; **Escape** ends the line.
3. Click a point to say what it is (door, stairs, lift, exit…), and for stairs, lifts and exits what they lead to on another plan.
   Click a way to say whether it has steps, is one way only, or is closed and until when.
4. Check it against the place, then **Confirm these ways**. No route uses them before.

### Asking from the 3D view

**Ask** (bottom left) knows what you are looking at: *What is this?*, *What has open tickets here?*, *Show
me the chillers* (the view goes there). **Speak** asks by voice, when the workspace has a speech-to-text model. It needs the
workspace's AI to be set up.

It can also make a tour: *Make a maintenance tour of this floor*, or, during one, *Add the pump after this*. The tour is
proposed, not made: **Apply** keeps it as a draft. Open the draft with **Edit**, read what is said at each stop (the records
it rests on are listed there), correct it or press **I have read it**, and only then can it be published.

*How do I get to the server room?* draws the way there, where the ways are drawn; where they are not, it says so.

## The tunnel

**Beam model → Tunnel with the hardware** (or **/tunnel**) draws a beam path to scale along `s`: each element
of the model, the rooms the path crosses as bands above it, and a dot under each element.

- grey: no hardware installed at that position;
- amber: hardware installed, but no room known for it;
- green: hardware installed and placed;
- red: the hardware has open tickets.

Click an element to see the hardware installed there: its serial, its room, its rack, its point on a floor
plan (a link opens the plan around it), what powers it and in which rack that supply is, and its open tickets.
Nothing is guessed: an element with nothing installed says so.

## Putting a record on the plan of the place it is in

A record said to be in a place — its **Located in**, or a `located in` relation — whose place has a floor plan
(its own, or the building's plan the room is drawn on) but which has no point on any plan yet, shows in **Indoors**:
*It is in … which has a floor plan, but it is on none of them yet*, with **Put it on the plan**. That opens the
placement already in that place and on that plan: click where it is and **Save** (top right). Right after a new
record is saved, the same is asked once. It is not offered to what is already shown on a plan another way: a unit
in a rack, or anything in a piece of equipment that has its point (a virtual machine on its host), is shown there;
a room or zone with an outline of its own, or one the plan itself draws, is drawn by it.

