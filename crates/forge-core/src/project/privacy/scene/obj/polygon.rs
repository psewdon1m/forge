use super::{Error, Result, unsupported};

const MAX_TESTS: usize = 16_000_000;
const AREA_EPSILON: f64 = 1e-10;
const PLANAR_EPSILON: f64 = 1e-7;
type Point = [f64; 3];

#[derive(Default)]
pub(in crate::project::privacy::scene) struct Budget(usize);

impl Budget {
    fn add(&mut self, count: usize) -> Result<()> {
        self.0 += count;
        if self.0 > MAX_TESTS {
            return Err(Error::Limit);
        }
        Ok(())
    }
}

pub(in crate::project::privacy::scene) fn triangulate(
    vertices: impl Iterator<Item = [f32; 3]>,
    budget: &mut Budget,
) -> Result<Vec<[usize; 3]>> {
    let mut points = vertices
        .map(|point| point.map(f64::from))
        .collect::<Vec<_>>();
    let count = points.len();
    let origin = points[0];
    let mut scale = 0.0_f64;
    for point in &mut points {
        *point = subtract(*point, origin);
        scale = point
            .iter()
            .fold(scale, |maximum, component| maximum.max(component.abs()));
    }
    if scale == 0.0 {
        return Err(unsupported());
    }
    for point in &mut points {
        *point = point.map(|component| component / scale);
    }

    let mut normal = [0.0; 3];
    for (a, b) in points.iter().zip(points.iter().cycle().skip(1)) {
        for (component, value) in normal.iter_mut().zip(cross(*a, *b)) {
            *component += value;
        }
    }
    let length = dot(normal, normal).sqrt();
    if length <= AREA_EPSILON {
        return Err(unsupported());
    }
    let normal = normal.map(|component| component / length);
    if points
        .iter()
        .any(|&point| dot(point, normal).abs() > PLANAR_EPSILON)
    {
        return Err(unsupported());
    }

    let polygon = Polygon { points, normal };
    let mut convex = true;
    for index in 0..count {
        let turn = polygon.turn(index, (index + 1) % count, (index + 2) % count);
        if turn.abs() <= AREA_EPSILON {
            return Err(unsupported());
        }
        convex &= turn > 0.0;
    }
    polygon.check_simple(budget)?;
    if convex {
        Ok((1..count - 1).map(|index| [0, index, index + 1]).collect())
    } else {
        polygon.ear_clip(budget)
    }
}

struct Polygon {
    points: Vec<Point>,
    normal: Point,
}

impl Polygon {
    fn turn(&self, a: usize, b: usize, c: usize) -> f64 {
        let ab = subtract(self.points[b], self.points[a]);
        let ac = subtract(self.points[c], self.points[a]);
        dot(cross(ab, ac), self.normal)
    }

    fn check_simple(&self, budget: &mut Budget) -> Result<()> {
        let count = self.points.len();
        for a in 0..count {
            let b = (a + 1) % count;
            for c in a + 2..count {
                let d = (c + 1) % count;
                if d == a {
                    continue;
                }
                budget.add(1)?;
                let [abc, abd, cda, cdb] = [
                    self.turn(a, b, c),
                    self.turn(a, b, d),
                    self.turn(c, d, a),
                    self.turn(c, d, b),
                ];
                if opposite(abc, abd) && opposite(cda, cdb)
                    || self.on_segment(a, b, c, abc)
                    || self.on_segment(a, b, d, abd)
                    || self.on_segment(c, d, a, cda)
                    || self.on_segment(c, d, b, cdb)
                {
                    return Err(unsupported());
                }
            }
        }
        Ok(())
    }

    fn on_segment(&self, a: usize, b: usize, p: usize, turn: f64) -> bool {
        turn.abs() <= AREA_EPSILON
            && self.points[a]
                .into_iter()
                .zip(self.points[b])
                .zip(self.points[p])
                .all(|((start, end), point)| {
                    (start.min(end) - AREA_EPSILON..=start.max(end) + AREA_EPSILON).contains(&point)
                })
    }

    fn ear_clip(&self, budget: &mut Budget) -> Result<Vec<[usize; 3]>> {
        let mut ring = (0..self.points.len()).collect::<Vec<_>>();
        let mut triangles = Vec::with_capacity(ring.len() - 2);
        while ring.len() > 3 {
            let len = ring.len();
            let mut ear = None;
            for center in 0..len {
                let a = ring[(center + len - 1) % len];
                let b = ring[center];
                let c = ring[(center + 1) % len];
                if self.turn(a, b, c) <= AREA_EPSILON {
                    continue;
                }
                budget.add(len - 3)?;
                let occupied = ring.iter().any(|&p| {
                    p != a
                        && p != b
                        && p != c
                        && self.turn(a, b, p) >= -AREA_EPSILON
                        && self.turn(b, c, p) >= -AREA_EPSILON
                        && self.turn(c, a, p) >= -AREA_EPSILON
                });
                if !occupied {
                    ear = Some((center, [a, b, c]));
                    break;
                }
            }
            let (center, triangle) = ear.ok_or_else(unsupported)?;
            triangles.push(triangle);
            ring.remove(center);
        }
        let last = [ring[0], ring[1], ring[2]];
        if self.turn(last[0], last[1], last[2]) <= AREA_EPSILON {
            return Err(unsupported());
        }
        triangles.push(last);
        Ok(triangles)
    }
}

fn opposite(a: f64, b: f64) -> bool {
    a > AREA_EPSILON && b < -AREA_EPSILON || b > AREA_EPSILON && a < -AREA_EPSILON
}

fn subtract(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
