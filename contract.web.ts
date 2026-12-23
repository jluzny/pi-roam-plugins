// Page contract for powerpack.tasks: side pane token so any view can open the session's Tasks pane.

import { plugin } from "@earendil-works/pi-roam/v1/web";

const tasksWeb = plugin("powerpack.tasks");

/** Token for the session's Tasks side pane (`useSessionSide().open(TasksPane)`). */
export const TasksPane = tasksWeb.sidePart<undefined>("pane");
