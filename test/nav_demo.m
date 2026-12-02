% Navigation demo (used by the integration test): Go to Definition, Find References, Rename.
function nav_demo()
  total = 0;
  for k = 1:3
    total = total + nav_twice(k);
  end
  s.total = total;          % a field, not the variable
  msg = 'total';            % a string
  r = debug_helper(total, [1 2]);
  h = @nav_twice;
  disp(feval('nav_twice', 2) + h(1) + r + numel(msg) + s.total);
end

function y = nav_twice(x)
  total = 2 * x;            % another function's variable
  y = total;
end
