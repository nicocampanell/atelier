#include <node_api.h>
#include <stdlib.h>
#include <stdbool.h>
#include <math.h>

extern char *atelier_resolve(int has_point, double x, double y);
extern int atelier_request_screen(void);
extern void atelier_free(char *value);

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  bool has_point;
  double x, y;
  char *result;
} ResolveWork;

static void execute_resolve(napi_env env, void *data) {
  (void)env;
  ResolveWork *work = data;
  work->result = atelier_resolve(work->has_point, work->x, work->y);
}
static void complete_resolve(napi_env env, napi_status status, void *data) {
  ResolveWork *work = data;
  napi_value value;
  if (status == napi_ok && work->result && napi_create_string_utf8(env, work->result, NAPI_AUTO_LENGTH, &value) == napi_ok) {
    napi_resolve_deferred(env, work->deferred, value);
  } else {
    napi_value message, error;
    napi_create_string_utf8(env, "Could not inspect the selected item.", NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, NULL, message, &error);
    napi_reject_deferred(env, work->deferred, error);
  }
  if (work->result) atelier_free(work->result);
  napi_delete_async_work(env, work->work);
  free(work);
}
static napi_value resolve_selection(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) return NULL;
  if (argc != 0 && argc != 2) { napi_throw_type_error(env, NULL, "Expected zero or two coordinates."); return NULL; }
  ResolveWork *work = calloc(1, sizeof(*work));
  if (!work) { napi_throw_error(env, NULL, "Out of memory."); return NULL; }
  if (argc == 2) {
    work->has_point = true;
    if (napi_get_value_double(env, args[0], &work->x) != napi_ok || napi_get_value_double(env, args[1], &work->y) != napi_ok || !isfinite(work->x) || !isfinite(work->y)) {
      free(work); napi_throw_type_error(env, NULL, "Coordinates must be finite numbers."); return NULL;
    }
  }
  napi_value promise, name;
  if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, "Atelier accessibility selection", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_async_work(env, NULL, name, execute_resolve, complete_resolve, work, &work->work) != napi_ok) {
    free(work); napi_throw_error(env, NULL, "Could not prepare selection."); return NULL;
  }
  if (napi_queue_async_work(env, work->work) != napi_ok) {
    napi_delete_async_work(env, work->work); free(work);
    napi_throw_error(env, NULL, "Could not queue selection."); return NULL;
  }
  return promise;
}
static napi_value request_screen(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value value;
  if (napi_get_boolean(env, atelier_request_screen() != 0, &value) != napi_ok) return NULL;
  return value;
}
static napi_value initialize(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"resolve", NULL, resolve_selection, NULL, NULL, NULL, napi_default, NULL},
    {"requestScreen", NULL, request_screen, NULL, NULL, NULL, napi_default, NULL},
  };
  if (napi_define_properties(env, exports, 2, methods) != napi_ok) return NULL;
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
