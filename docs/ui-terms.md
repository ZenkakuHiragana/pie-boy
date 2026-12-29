# Screen and input terms

- **Outer tab** names a group, such as MAP. **Inner tab** names a page
  within it, such as TREE. The **page** is what that inner tab shows.
- **Layout** places panels on a page. A **split** divides a region among
  its children. A **divider** is a movable boundary between neighbours.
- **Component** is a building block of the display. A **panel** is a
  region the user operates as a unit, including by scrolling. A border
  does not make a panel. The editor is operated separately from the page.
- **Focus** determines who receives keyboard input. **Panel mode** gives
  the keys to the selected panel rather than Pi's editor.
- **Panel selection** remembers which panel to operate on a page.
  **Item selection** identifies an item within a panel. On MAP > TREE,
  switching to LOCATION to scroll the preview changes the selected panel,
  not the selected message or the current conversation position.
- **Viewport** is the visible portion of content. Scrolling it with a wheel
  does not by itself move keyboard focus.
- **Action** names an operation. A **binding** assigns keys to an action.
