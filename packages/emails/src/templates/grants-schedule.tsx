import { flat_colors } from "@better-giving/brand/flat";
import type { CSSProperties } from "react";
import { Text } from "react-email";
import { Code } from "../components/code";
import { KeyValue, KeyValues } from "../components/key-value";
import { PlatformLayout } from "../components/platform-layout";

/** taken from the npo's grant for a gift it owes on; negative when the gift
 * is due back to it instead */
interface IDeduction {
  donation_id: string;
  usd: number;
}

interface IRow {
  id: number;
  name: string;
  /** the pending total, before anything owed */
  amount: number;
  min: number;
  /** recovered: owed at least its pending total, so settled with no transfer.
   * manual_wire: left to a wire sent by hand, outside the run's totals */
  effect: "pass" | "skipped" | "recovered" | "manual_wire";
  /** set when the run nets what npos owe: what the transfer sends */
  net?: number;
  deductions?: IDeduction[];
}

export interface IData {
  rows: IRow[];
  total_grant: number;
  wise_usd_balance: number;
  report_period: string;
  low_balance: boolean;
}

const th: CSSProperties = {
  whiteSpace: "nowrap",
  backgroundColor: flat_colors.gray_3,
  // tinted surface carries its own ink; inheritance loses in clients that
  // force their own text color onto an explicit background
  color: flat_colors.gray_11,
  fontWeight: 400,
  fontSize: 12,
  lineHeight: "16px",
  textAlign: "left",
};
const th_right: CSSProperties = { ...th, textAlign: "right" };

const figure: CSSProperties = {
  textAlign: "right",
  whiteSpace: "nowrap",
  fontSize: 13,
  lineHeight: "20px",
  fontVariantNumeric: "tabular-nums",
};

const rule = `1px solid ${flat_colors.border}`;

const usd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** a deduction reads as money taken, a due-back as money added */
const signed = (deducted: number) =>
  deducted > 0
    ? `\u2212${usd(deducted)}`
    : deducted < 0
      ? `+${usd(-deducted)}`
      : usd(0);

interface IGrant {
  row: IRow;
  /** the run nets what npos owe, so its Owed and Net columns show */
  nets: boolean;
}

/** a nonprofit over three lines of the table: its name, its id and what the
 * run does with it, then its figures */
function Grant({ row: r, nets }: IGrant) {
  const wire = r.effect === "manual_wire";
  const n_cols = nets ? 4 : 2;
  const color =
    r.effect === "skipped" ? flat_colors.gray_11 : flat_colors.gray_12;
  const tr = wire ? { backgroundColor: flat_colors.accent_2 } : undefined;
  const td: CSSProperties = { ...figure, padding: "6px 8px 10px 0", color };
  /** the figure a wire is sent from */
  const wired: CSSProperties = wire ? { ...td, fontWeight: 600 } : td;
  const width = `${100 / n_cols}%`;
  return (
    <>
      <tr style={tr}>
        <td
          colSpan={n_cols}
          style={{
            borderTop: rule,
            padding: "10px 8px 0",
            fontSize: 14,
            lineHeight: "20px",
            color,
          }}
        >
          {r.name}
        </td>
      </tr>
      <tr style={tr}>
        <td
          colSpan={n_cols - 1}
          style={{
            padding: "2px 8px 0",
            verticalAlign: "baseline",
            fontSize: 12,
            lineHeight: "20px",
            color: flat_colors.gray_11,
          }}
        >
          ID{" "}
          <code style={{ fontFamily: "monospace", fontSize: 12 }}>{r.id}</code>
        </td>
        <td
          align="right"
          style={{
            padding: "2px 8px 0 0",
            verticalAlign: "baseline",
            textAlign: "right",
            whiteSpace: "nowrap",
            fontSize: 13,
            lineHeight: "20px",
            color,
            fontWeight: wire ? 600 : undefined,
          }}
        >
          {wire ? "manual wire" : r.effect}
        </td>
      </tr>
      <tr style={tr}>
        <td align="right" width={width} style={nets ? td : wired}>
          {usd(r.amount)}
        </td>
        {nets && (
          <td align="right" width={width} style={td}>
            {signed((r.deductions ?? []).reduce((a, d) => a + d.usd, 0))}
          </td>
        )}
        {nets && (
          <td align="right" width={width} style={wired}>
            {r.net === undefined ? "—" : usd(r.net)}
          </td>
        )}
        <td align="right" width={width} style={td}>
          {usd(r.min)}
        </td>
      </tr>
    </>
  );
}

function Jsx({
  rows,
  total_grant,
  wise_usd_balance,
  report_period,
  low_balance,
}: IData) {
  const nets = rows.some((r) => r.net !== undefined);
  const deductions = rows.flatMap((r) =>
    (r.deductions ?? []).map((d) => ({ ...d, npo_id: r.id }))
  );
  const wires = rows.filter((r) => r.effect === "manual_wire");
  const wires_total = wires.reduce((a, r) => a + (r.net ?? r.amount), 0);
  return (
    <PlatformLayout>
      <Text style={{ fontWeight: 600, fontSize: 16 }}>
        {low_balance
          ? "⚠️ WARNING: Low Wise balance for grants"
          : "Grants Schedule"}
      </Text>

      <KeyValues>
        <KeyValue label="Period" value={<Code>{report_period}</Code>} />
        <KeyValue label="Grant total" value={usd(total_grant)} />
        <KeyValue
          label="Wise USD balance"
          value={
            low_balance ? (
              <span style={{ color: flat_colors.destructive, fontWeight: 600 }}>
                {usd(wise_usd_balance)}
              </span>
            ) : (
              usd(wise_usd_balance)
            )
          }
        />
        {wires.length > 0 && (
          <KeyValue
            label="Manual wires"
            value={usd(wires_total)}
            note={`${wires.length} ${wires.length === 1 ? "nonprofit" : "nonprofits"}`}
          />
        )}
      </KeyValues>

      {/* react-email's text conversion lays this out as rows and columns;
      unmarked, every cell runs into the next */}
      <table
        data-text-format="dataTable"
        cellPadding={0}
        cellSpacing={0}
        style={{ borderCollapse: "collapse", width: "100%", marginTop: 19 }}
      >
        <thead>
          <tr>
            <th
              colSpan={nets ? 3 : 1}
              align="left"
              style={{ ...th, padding: "8px 8px 0" }}
            >
              Name
            </th>
            <th align="right" style={{ ...th_right, padding: "8px 8px 0 0" }}>
              Effect
            </th>
          </tr>
          <tr>
            {(nets ? ["Grant", "Owed", "Net", "Min"] : ["Grant", "Min"]).map(
              (h) => (
                <th
                  key={h}
                  align="right"
                  style={{ ...th_right, padding: "8px 8px 8px 0" }}
                >
                  {h}
                </th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Grant key={r.id} row={r} nets={nets} />
          ))}
        </tbody>
      </table>

      {wires.length > 0 && (
        <Text
          style={{
            marginTop: 12,
            fontSize: 12,
            lineHeight: "18px",
            color: flat_colors.gray_11,
          }}
        >
          <b style={{ color: flat_colors.gray_12 }}>manual wire</b> is not sent
          by this run: send the {nets ? "Net" : "Grant"} less any wire fee, then
          mark it wired on the Manual wires page.
        </Text>
      )}

      {deductions.length > 0 && (
        <>
          <Text style={{ fontWeight: 600, marginTop: 24 }}>
            Deductions by gift
          </Text>
          <table
            data-text-format="dataTable"
            cellPadding={0}
            cellSpacing={0}
            style={{
              borderCollapse: "collapse",
              width: "100%",
              tableLayout: "fixed",
            }}
          >
            <thead>
              <tr>
                <th align="left" style={{ ...th, padding: "8px" }}>
                  Gift
                </th>
                <th
                  align="left"
                  style={{ width: 60, ...th, padding: "8px 8px 8px 0" }}
                >
                  NPO ID
                </th>
                <th
                  align="right"
                  style={{ width: 84, ...th_right, padding: "8px 8px 8px 0" }}
                >
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {deductions.map((d) => (
                <tr key={`${d.npo_id}:${d.donation_id}`}>
                  <td
                    style={{
                      borderTop: rule,
                      padding: "8px",
                      verticalAlign: "baseline",
                      lineHeight: "18px",
                      overflowWrap: "anywhere",
                      // for clients that don't know "anywhere"
                      wordBreak: "break-word",
                    }}
                  >
                    <Code>{d.donation_id}</Code>
                  </td>
                  <td
                    style={{
                      borderTop: rule,
                      padding: "8px 8px 8px 0",
                      verticalAlign: "baseline",
                      whiteSpace: "nowrap",
                    }}
                  >
                    <Code>{d.npo_id}</Code>
                  </td>
                  <td
                    align="right"
                    style={{
                      ...figure,
                      borderTop: rule,
                      padding: "8px 8px 8px 0",
                      verticalAlign: "baseline",
                    }}
                  >
                    {signed(d.usd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </PlatformLayout>
  );
}

export const template = (data: IData) => ({
  node: <Jsx {...data} />,
  subject: data.low_balance
    ? "WARNING: Low wise balance for grants"
    : "Grants schedule",
});
