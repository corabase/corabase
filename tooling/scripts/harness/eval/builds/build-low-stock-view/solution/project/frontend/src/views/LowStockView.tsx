import { useRows, useRowWrites, useSnackbarController } from "@corabase/app";
import { Button, Card, CircularProgressCenter, Container, Typography } from "@corabase/ui";

type Product = { id: string; name: string; stock: number; reorderLevel: number; discontinued?: boolean };

export function LowStockView() {
    const snackbar = useSnackbarController();
    const { rows, loading } = useRows<Product>("products", { limit: 1000 });
    const { update } = useRowWrites();
    if (loading && rows.length === 0) return <CircularProgressCenter/>;

    const low = rows.filter(r => !r.discontinued && r.stock < r.reorderLevel)
        .sort((a, b) => (b.reorderLevel - b.stock) - (a.reorderLevel - a.stock));

    const restock = async (row: Product) => {
        try {
            await update<Product>("products", row.id, { stock: row.reorderLevel * 2 });
        } catch (error) {
            snackbar.open({ type: "error", message: error instanceof Error ? error.message : String(error) });
        }
    };

    return (
        <Container maxWidth="4xl" className="py-8 flex flex-col gap-4">
            <Typography variant="h5">Low stock</Typography>
            {low.length === 0 && <Typography color="secondary">Everything is in stock</Typography>}
            {low.map(row => (
                <Card key={row.id} data-testid="low-stock-row" className="p-4 flex items-center justify-between gap-4">
                    <Typography variant="subtitle2">{row.name}</Typography>
                    <Typography variant="body2" color="secondary">{`${row.reorderLevel - row.stock} short`}</Typography>
                    <Button aria-label={`Restock ${row.name}`} onClick={() => restock(row)}>Restock</Button>
                </Card>
            ))}
        </Container>
    );
}
