import { supabase } from "./supabase";

export type UserActivityAction =
  | "login"
  | "view_page"
  | "presence_ping"
  | "create_post"
  | "join_group"
  | "request_group_access"
  | "logout";

export const logUserActivity = async (
  actionType: UserActivityAction,
  page?: string,
  accessToken?: string,
) => {
  if (!supabase) return;

  if (!accessToken) {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      console.warn("Could not check the session before logging activity:", error.message);
      return;
    }
    if (!data.session) return;
  }

  try {
    const { error } = await supabase.functions.invoke("log-user-activity", {
      body: {
        action_type: actionType,
        ...(page ? { metadata: { page } } : {}),
      },
      ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
    });
    if (error) console.warn("User activity could not be logged:", error.message);
  } catch (error) {
    console.warn("User activity could not be logged:", error);
  }
};
