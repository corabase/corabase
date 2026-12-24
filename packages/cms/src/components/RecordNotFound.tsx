import React from "react";
import type { AdminCollection } from "@corabase/cms-types";
import { Button, CenteredView, Typography } from "@corabase/ui";
import { useTranslation } from "@corabase/app";
import { Link } from "react-router";
import { useUrlController } from "../hooks/navigation/contexts/UrlContext";

/** What a record's screen says when the record its address names is not there, with the way back to its table. */
export function RecordNotFound({ collection, path }: { collection: AdminCollection, path: string }) {
    const { t } = useTranslation();
    const urlController = useUrlController();
    return (
        <CenteredView>
            <div className="flex flex-col items-center gap-2 text-center">
                <Typography variant="label">{t("entity_not_found")}</Typography>
                <Typography variant="body2" color="secondary">{t("entity_not_found_body")}</Typography>
                {/* No CMS route serves an embedded page, so there is no collection to go back to. */}
                {urlController.routesMounted !== false && <Button
                    variant="text"
                    component={Link}
                    to={urlController.buildUrlCollectionPath(path)}
                >
                    {t("back_to_collection", { name: collection.name ?? path })}
                </Button>}
            </div>
        </CenteredView>
    );
}
